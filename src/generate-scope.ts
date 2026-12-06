/**
 * Optional LLM step: turn a plain-English job description into a scope, then
 * price it deterministically. Requires ANTHROPIC_API_KEY (see .env.example).
 *
 * This is a one-shot simplification of the original project's multi-turn intake.
 * The point is to show the seam: the model returns scope only, the engine prices it.
 *
 *   npm run generate -- "Build a 16x20 pressure-treated deck with stairs"
 */
import { buildSystemPrompt, fenceUserInput } from './foreman-prompt';
import { calculateEstimate, scopeProblems, ScopeData } from './estimate-engine';

// Load .env when there is one, so "cp .env.example .env" is all the setup needed.
// A variable already set in the shell wins. Needs Node 20.12 or later; on an
// older Node the call does not exist and the shell's environment is used as is.
try {
  process.loadEnvFile();
} catch {
  // no .env file (or an older Node): nothing to load
}

const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';

// The intake prompt is written for a conversation. This script has one turn, so
// the "no follow-ups" rule goes in the system prompt, where our own instructions
// belong. The user turn then holds the job description and nothing else.
const ONE_SHOT_RULE =
  '\n\n## ONE-SHOT MODE\n\nThere is no conversation here. Do not ask follow-up questions. ' +
  'Output the scope JSON now and list every assumption you had to make.';

/**
 * The request body for the scope call. Kept apart from the network call so a
 * test can check what is sent: the job description is untrusted, so it travels
 * inside the input fence, alone in the user turn.
 */
export function buildScopeRequest(description: string, trade: string, metro: string, state: string) {
  const system = buildSystemPrompt({
    trade,
    metro,
    state,
    materialMultiplier: 1,
    laborMultiplier: 1,
    pricingContext: '',
    hasPhotos: false,
  });

  return {
    model: MODEL,
    // Room for the short written review the prompt asks for plus the scope JSON.
    max_tokens: 4096,
    system: system + ONE_SHOT_RULE,
    messages: [{ role: 'user' as const, content: fenceUserInput(description) }],
  };
}

/**
 * Pull the scope out of the model's reply and check it before anything is
 * priced. The reply is model output, so it is treated like any other outside
 * input: a scope with a negative, zero or unreadable quantity is refused here.
 */
export function parseScopeReply(text: string): ScopeData {
  // The prompt asks for a ```scope fenced block, so that one wins when it is
  // there. A model sometimes labels the block ```json instead. With no fenced
  // block at all, take the outermost braces.
  const fenced =
    text.match(/```scope\s*([\s\S]*?)```/) ?? text.match(/```json\s*([\s\S]*?)```/i);
  const bare = text.match(/\{[\s\S]*\}/);
  const raw = fenced ? fenced[1] : bare ? bare[0] : null;
  if (!raw) throw new Error('No scope JSON found in model output:\n' + text);

  let scope: unknown;
  try {
    scope = JSON.parse(raw);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`The scope in the model output is not valid JSON (${why}):\n${text}`);
  }
  const problems = scopeProblems(scope);
  if (problems.length > 0) {
    throw new Error('The model returned a scope that cannot be priced:\n  ' + problems.join('\n  '));
  }
  return scope as ScopeData;
}

async function generateScope(
  description: string,
  trade: string,
  metro: string,
  state: string,
): Promise<ScopeData> {
  if (!API_KEY) {
    throw new Error('Set ANTHROPIC_API_KEY to run the LLM step. (npm run demo needs no key.)');
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(buildScopeRequest(description, trade, metro, state)),
  });

  if (!res.ok) {
    throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
  }

  const data = (await res.json()) as {
    content: Array<{ type: string; text?: string }>;
    stop_reason?: string;
  };
  if (data.stop_reason === 'max_tokens') {
    throw new Error('The reply was cut off before the scope was complete. Raise max_tokens and run it again.');
  }
  return parseScopeReply(data.content.map((c) => c.text ?? '').join(''));
}

async function main() {
  const description =
    process.argv.slice(2).join(' ') ||
    'Build a 16x20 ground-level pressure-treated deck with stairs and railing';

  const scope = await generateScope(description, 'Carpenter', 'Birmingham', 'AL');
  const est = calculateEstimate(scope, 'Carpenter', '35242');

  console.log(JSON.stringify(
    {
      projectType: scope.projectType,
      scope: { materials: scope.materials, labor: scope.labor, equipment: scope.equipment },
      estimateRange: [est.totalLow, est.totalHigh],
      matchRate: 1 - est.diagnostics.overall.fallbackRatio,
    },
    null,
    2,
  ));
}

// Run only as a script (npm run generate), not when a test imports the request builder.
if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
