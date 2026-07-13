# Foreman — Grounded Construction Estimate Engine

Turn a plain-English construction job into a priced estimate — **without letting the LLM invent numbers.**

An LLM reads the job and produces a *scope* (quantities, crew sizes, durations — **no dollar amounts**). A deterministic TypeScript engine prices that scope from a cost catalog, applies regional multipliers and waste factors, and reports how confident each line-item match was. Same scope + same ZIP always yields the same price.

> Extracted and generalized from my own project, **Foreman** ([kerrn.ai](https://kerrn.ai)). The pricing data in this repo is **synthetic sample data**, not a real cost dataset.

## Why it's built this way

LLMs are great at understanding a messy job description and untrustworthy at arithmetic you can bill against. So the model never touches money:

```
 plain-English job
        │
        ▼
┌────────────────────┐   scope JSON       ┌─────────────────────────┐
│  LLM               │  (quantities,      │  estimate-engine.ts      │
│  foreman-prompt.ts │─  crews, days —   ─▶│  deterministic pricing   │──▶ priced estimate
│  scope only        │   NO prices)       │  + match diagnostics     │    + confidence
└────────────────────┘                    └─────────────────────────┘
```

- **No hallucinated prices.** The model outputs only scope; every dollar is computed by deterministic code.
- **Auditable matches.** Each line item is fuzzy-matched to the catalog and tagged `catalog_direct` / `catalog_adjacent` / `fallback_generic`, with a confidence score and an overall match rate.
- **Regional + waste aware.** ZIP → metro multipliers for material and labor; per-category waste factors; overhead / profit / contingency margins.
- **Injection-fenced prompt.** User input is wrapped in explicit untrusted-input markers and the model is instructed to treat it as data only.

## Quickstart

```bash
npm install
npm run demo        # prices a sample deck build — no API key needed
npm test            # deterministic-pricing checks
npm run typecheck
```

Optional LLM step (turn a description into a scope, then price it) — needs an Anthropic key:

```bash
cp .env.example .env        # add ANTHROPIC_API_KEY
npm run generate -- "Build a 16x20 pressure-treated deck with stairs and railing"
```

## Layout

| Path | What |
|---|---|
| `src/foreman-prompt.ts` | The scope-only system prompt — photo confidence tiers, injection fencing, JSON schema, trade productivity reference |
| `src/estimate-engine.ts` | Deterministic pricing — fuzzy match, regional multipliers, waste, margins, match diagnostics |
| `src/generate-scope.ts` | Optional: LLM (Claude) → scope JSON |
| `src/demo.ts` | Runnable sample estimate (no key needed) |
| `data/*.json` | **Synthetic** sample catalog, regional multipliers, equipment rates |
| `test/` | Pricing invariants — determinism, subtotal math, regional deltas, fallback behavior |

## A note on the data

`data/*.json` are illustrative sample values for demonstration only — not a licensed or authoritative cost dataset. Replace them with your own sourced pricing for real use.

## License

MIT © Bradley McGlawn
