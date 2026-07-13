/**
 * Optional LLM step: turn a plain-English job description into a scope, then
 * price it deterministically. Requires ANTHROPIC_API_KEY (see .env.example).
 *
 * This is a one-shot simplification of the product's multi-turn intake — the
 * point is to show the seam: the model returns scope only, the engine prices it.
 *
 *   npm run generate -- "Build a 16x20 pressure-treated deck with stairs"
 */
import { buildSystemPrompt } from './foreman-prompt';
import { calculateEstimate, ScopeData } from './estimate-engine';

const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';

async function generateScope(
  description: string,
  trade: string,
  metro: string,
  state: string,
): Promise<ScopeData> {
  if (!API_KEY) {
    throw new Error('Set ANTHROPIC_API_KEY to run the LLM step. (npm run demo needs no key.)');
  }

  const system = buildSystemPrompt({
    trade,
    metro,
    state,
    materialMultiplier: 1,
    laborMultiplier: 1,
    pricingContext: '',
    hasPhotos: false,
  });

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1500,
      system,
      messages: [
        { role: 'user', content: `Job description: ${description}\n\nSkip the follow-up questions and output the scope JSON now.` },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
  }

  const data = (await res.json()) as { content: Array<{ type: string; text?: string }> };
  const text = data.content.map((c) => c.text ?? '').join('');

  // The prompt emits the scope inside a ```scope fenced block.
  const fenced = text.match(/```scope\s*([\s\S]*?)```/);
  const bare = text.match(/\{[\s\S]*\}/);
  const raw = fenced ? fenced[1] : bare ? bare[0] : null;
  if (!raw) throw new Error('No scope JSON found in model output:\n' + text);

  return JSON.parse(raw) as ScopeData;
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

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
