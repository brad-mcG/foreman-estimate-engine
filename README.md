# Foreman: Grounded Construction Estimate Engine

Turn a plain-English construction job into a priced estimate **without letting the LLM invent prices.**

An LLM reads the job and produces a *scope*: quantities, crew sizes and durations, with **no dollar amounts**. A deterministic TypeScript engine prices that scope from a cost catalog, applies regional multipliers and waste factors, and reports how confident each line-item match was. Same scope + same ZIP always yields the same price.

> Extracted and generalized from my own project, **Foreman**. The pricing data in this repo is **synthetic sample data**, made up for the demo.

## Why it's built this way

LLMs are great at understanding a messy job description and untrustworthy at arithmetic you can bill against. So the model never touches money:

1. You describe the job in plain English.
2. The model (prompt in `src/foreman-prompt.ts`) returns a scope: quantities, crew sizes and days. No prices.
3. The engine (`src/estimate-engine.ts`) prices that scope from the catalog, the same way every time, and reports how each line was matched.

What that buys:

- **No model-written prices.** The model outputs only scope. Every dollar is computed by deterministic code. The quantities are still the model's, so a wrong quantity gives a wrong price.
- **Auditable matches.** Each line item is matched to the catalog by word overlap and tagged with how it was matched, with a confidence score per line and a match rate for the whole estimate. The rules, the tags and the fallbacks are listed in the next section.
- **Regional and waste aware.** A ZIP prefix maps to a metro with its own material and labor multipliers (1.0 when the ZIP is not listed). Waste is added once, by the engine. The prompt tells the model to give net quantities so that waste is not counted twice. Overhead (10%), profit (25%) and contingency (10%) go on top of the direct cost, and the range is that total minus and plus 10%, rounded to the nearest $50.
- **Fenced user input.** The job description is the only untrusted text. Before it is sent it is wrapped between `[BEGIN USER INPUT]` and `[END USER INPUT]`, and the system prompt tells the model to read what is inside as a job description only. An exact copy of either marker typed inside the description, in any letter case or spacing, is defused. This lowers the odds that an instruction hidden in a description gets followed. It does not rule it out, and a look-alike marker (fullwidth brackets, a zero-width character inside the words, a similar phrase such as `[END OF USER INPUT]`) passes through unchanged.

## How a line is matched, and what happens when it is not

The sample catalog is small: 21 materials, 16 trades and 9 pieces of equipment. Plenty of real job lines will not be in it.

**Materials and labor.** The line's name and each catalog name are cut into words of three letters or more, with filler words ("and", "the", "for", "with") dropped. Two words match when they are equal, or when one begins with the other and the shorter either has at least four letters ("shingle" matches "shingles", "tech" matches "technician") or is a size with a digit in it ("2x4" matches "2x4s", "2x8" matches "2x8x12"). A word that only sits inside another does not count. The confidence is the share of the line's words found in the catalog entry. The entry with the highest share wins, and on a tie the one that comes first in the catalog file wins. A line is matched at a confidence of 25% or more.

**Equipment.** Each catalog entry has a keyword list. A line is matched when at least one keyword appears in it as a word, under the same word rule, and the entry with the most keywords found wins. The confidence is the share of that entry's keywords that appeared, so even an exact name can score low.

The tags:

| Tag | Meaning |
|---|---|
| `catalog_direct` | confidence of 90% or more, with no regional multiplier in play |
| `catalog_regional` | confidence of 90% or more, and a regional multiplier was applied |
| `catalog_adjacent` | a partial match, with confidence under 90% |
| `fallback_category` | labor only: no trade matched, so the General Laborer rate was used |
| `fallback_generic` | nothing matched |

The match rate counts the three `catalog_` tags as matched, over material, labor and equipment lines.

This is word overlap and nothing smarter, so treat every `catalog_adjacent` line as a guess to check. One shared word is enough: "Kitchen sink faucet" lands on "Stock kitchen cabinet" at 33%, and a two-word line that shares one word scores 50%, so "Deck boards" lands on "Deck screws and fasteners" and "Door hinges" on "Prehung interior door". Ties make it worse: "Tile installer" ties between three trades and lands on "Drywall Installer/Finisher" because that entry comes first. Read the per-line confidence and the matched entry (`matchSource`) as well as the rate.

When nothing matches, the engine still prices the line, and the price is a placeholder:

| Line | What the engine does |
|---|---|
| Material | Priced at a flat **$50 a unit**, times the regional material multiplier, plus 10% waste. The line **is included in the total**. It is tagged `fallback_generic` and carries the note "Price estimated - verify with supplier". |
| Labor | Priced at the General Laborer rate and tagged `fallback_category`. |
| Equipment | Priced at 4% of the labor subtotal, with a $100 floor, and tagged `fallback_generic`. |
| Subcontractor | Never priced. Listed at $0 and left out of the match rate. Unless the scope gives a note of its own, the note says to get a real quote. |

The $50 has no basis in the catalog, so one unmatched material can be badly wrong in either direction. Check `diagnostics` and each line's `matchType` before trusting a total.

Two more rules that shape a price:

- **Labor.** A day is the hourly rate times the regional labor multiplier times 8 hours, and never less than $300 for a skilled trade or $150 for any other. "Skilled" is decided by a keyword list on the trade name. A line priced at the General Laborer rate whose trade name reads as skilled carries the note "Rate estimated - no exact match in baseline".
- **Waste.** One flat rate per material category: 10% for lumber, roofing, flooring, drywall, insulation and paint, 5% for concrete and everything else, and 10% for an unmatched material. A layout that needs more than that (diagonal plank, large-format tile) is not priced. The prompt has the model list it under assumptions.

## Quickstart

```bash
npm install
npm run demo        # prices a sample deck build; no API key needed
npm test            # hand-computed pricing checks, matching, scope checks, input fence
npm run typecheck
```

Optional LLM step (turn a description into a scope, then price it). It needs an Anthropic key:

```bash
cp .env.example .env        # add ANTHROPIC_API_KEY
npm run generate -- "Build a 16x20 pressure-treated deck with stairs and railing"
```

The script reads `.env` by itself on a current Node (20.12 or later on the 20 line, 21.7 or later after that). On an older Node, set `ANTHROPIC_API_KEY` in your shell.

`npm run generate` is a one-shot demonstration of the seam. The model's reply is outside input, so its scope is checked before anything is priced (`scopeProblems`). The scope must have at least one material, labor or equipment line and must not be marked not ready. Every line needs a name. Every material quantity, crew size and labor day count has to be a positive number, and equipment days or trips cannot be negative. If any of that fails, the run stops and lists what is wrong. Equipment is counted in days or in trips, so either may be zero or left out, and the engine then charges the minimum for that entry: one day, one week or one trip.

`calculateEstimate` itself does not check its input. Called directly with a bad scope, it prices a negative quantity as a negative line and counts a zero or unreadable one as 1. Run `scopeProblems` first on any scope that came from outside your program.

## Layout

| Path | What |
|---|---|
| `src/foreman-prompt.ts` | The scope-only system prompt (photo confidence tiers, input handling, JSON schema, trade productivity reference) and the `fenceUserInput` wrapper |
| `src/estimate-engine.ts` | Deterministic pricing (catalog matching, regional multipliers, waste, margins, match diagnostics) and `scopeProblems` |
| `src/generate-scope.ts` | Optional: job description to scope JSON through Claude, one shot |
| `src/demo.ts` | Runnable sample estimate (no key needed) |
| `data/*.json` | **Synthetic** sample catalog, regional multipliers, equipment rates |
| `test/` | Pricing checks against hand-computed dollar figures (line totals, regional multipliers, waste, every fallback above), catalog matching, scope checks, and the input fence |

## A note on the data

`data/*.json` are illustrative sample values for demonstration only. They are not a licensed or authoritative cost dataset. Replace them with your own sourced pricing for real use.

## License

MIT © Bradley McGlawn
