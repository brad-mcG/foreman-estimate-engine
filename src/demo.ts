/**
 * Runnable demo — prices a sample deck build through the deterministic engine.
 * No API key required. Pass a ZIP to see regional pricing shift:
 *   npm run demo            (Birmingham, AL)
 *   npm run demo -- 10001   (New York, NY)
 */
import { calculateEstimate, ScopeData } from './estimate-engine';

// A scope is what the LLM produces: quantities, crews, durations — NO prices.
const sampleScope: ScopeData = {
  ready: true,
  projectType: 'Deck Build',
  summary: '16x20 ground-level pressure-treated deck with stairs and railing',
  assumptions: ['Mid-range materials', 'Standard site access', 'No structural complications'],
  risksAndNotes: ['Lumber prices are volatile — verify with your supplier', 'Permit costs vary by jurisdiction'],
  dontForget: ['Sales tax', 'Delivery / freight', 'Permit and inspection fees'],
  materials: [
    { item: 'Pressure-treated lumber 2x8', quantity: 60, unit: 'board' },
    { item: 'Concrete ready-mix', quantity: 6, unit: 'cubic yard' },
    { item: 'Deck screws and fasteners', quantity: 8, unit: 'box' },
  ],
  labor: [
    { trade: 'Framing Carpenter', crewSize: 2, days: 4, description: 'Frame and deck the structure' },
    { trade: 'General Laborer', crewSize: 1, days: 4, description: 'Site support and cleanup' },
  ],
  equipment: [
    { item: 'Dumpster', days: 1, description: 'Debris haul-off' },
  ],
  subcontractors: [],
  tradesInvolved: ['Carpentry', 'Concrete', 'General Labor'],
};

const zip = process.argv[2] || '35242'; // Birmingham, AL by default
const est = calculateEstimate(sampleScope, 'Carpenter', zip);

const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const pct = (n: number) => Math.round(n * 100) + '%';

console.log(`\nForeman Estimate — ${est.projectType}  (zip ${zip})`);
console.log('='.repeat(56));
console.log(est.summary + '\n');

console.log('MATERIALS');
for (const m of est.materials) {
  console.log(`  ${(m.item ?? '').padEnd(34)} ${money(m.total).padStart(9)}   [${m.matchType} ${pct(m.matchConfidence ?? 0)}]`);
}
console.log(`  ${'Subtotal'.padEnd(34)} ${money(est.materialsSubtotal).padStart(9)}\n`);

console.log('LABOR');
for (const l of est.labor) {
  console.log(`  ${(l.trade ?? '').padEnd(34)} ${money(l.total).padStart(9)}   ${l.crewSize}x${l.days}d @ ${money(l.dailyRate ?? 0)}/day`);
}
console.log(`  ${'Subtotal'.padEnd(34)} ${money(est.laborSubtotal).padStart(9)}\n`);

console.log('EQUIPMENT');
for (const e of est.equipment) {
  console.log(`  ${(e.item ?? '').padEnd(34)} ${money(e.total).padStart(9)}`);
}
console.log(`  ${'Subtotal'.padEnd(34)} ${money(est.equipmentSubtotal).padStart(9)}\n`);

console.log('-'.repeat(56));
console.log(`  ${'Direct cost'.padEnd(34)} ${money(est.directCostTotal).padStart(9)}`);
console.log(`  ${'Overhead (10%)'.padEnd(34)} ${money(est.overhead).padStart(9)}`);
console.log(`  ${'Profit (25%)'.padEnd(34)} ${money(est.profitMargin).padStart(9)}`);
console.log(`  ${'Contingency (10%)'.padEnd(34)} ${money(est.contingency).padStart(9)}`);
console.log('='.repeat(56));
console.log(`  ESTIMATE RANGE:  ${money(est.totalLow)} – ${money(est.totalHigh)}`);
console.log(`  Match rate: ${pct(1 - est.diagnostics.overall.fallbackRatio)} of line items matched to catalog\n`);
