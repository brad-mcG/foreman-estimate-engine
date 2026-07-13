/**
 * Pricing invariants for the deterministic engine. No framework, no key:
 *   npm test   (runs this file via tsx)
 * Exits non-zero if any assertion fails.
 */
import assert from 'node:assert/strict';
import { calculateEstimate, ScopeData } from '../src/estimate-engine';

const scope: ScopeData = {
  ready: true,
  projectType: 'Deck Build',
  summary: 'test scope',
  assumptions: [],
  risksAndNotes: [],
  dontForget: [],
  tradesInvolved: [],
  materials: [
    { item: 'Pressure-treated lumber 2x8', quantity: 60, unit: 'board' },
    { item: 'Unobtanium flux capacitor', quantity: 1, unit: 'each' }, // no catalog match
  ],
  labor: [
    { trade: 'Framing Carpenter', crewSize: 2, days: 4, description: 'frame' },
    { trade: 'General Laborer', crewSize: 1, days: 4, description: 'help' },
  ],
  equipment: [{ item: 'Dumpster', days: 1, description: 'haul' }],
  subcontractors: [],
};

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log('  ok -', name);
}

console.log('estimate-engine invariants');

check('deterministic: same input => same total', () => {
  const a = calculateEstimate(scope, 'Carpenter', '35242');
  const b = calculateEstimate(scope, 'Carpenter', '35242');
  assert.equal(a.totalWithMargins, b.totalWithMargins);
});

check('subtotals sum to direct cost', () => {
  const e = calculateEstimate(scope, 'Carpenter', '35242');
  assert.equal(
    e.directCostTotal,
    e.materialsSubtotal + e.laborSubtotal + e.equipmentSubtotal + e.subcontractorSubtotal,
  );
});

check('overhead / profit / contingency applied correctly', () => {
  const e = calculateEstimate(scope, 'Carpenter', '35242');
  assert.equal(e.overhead, Math.round(e.directCostTotal * 0.1));
  assert.equal(e.profitMargin, Math.round(e.directCostTotal * 0.25));
  assert.equal(e.contingency, Math.round(e.directCostTotal * 0.1));
  assert.equal(e.totalWithMargins, e.directCostTotal + e.overhead + e.profitMargin + e.contingency);
});

check('regional multiplier: NYC labor costs more than Birmingham', () => {
  const bham = calculateEstimate(scope, 'Carpenter', '35242');
  const nyc = calculateEstimate(scope, 'Carpenter', '10001');
  assert.ok(nyc.laborSubtotal > bham.laborSubtotal, `expected NYC ${nyc.laborSubtotal} > BHM ${bham.laborSubtotal}`);
});

check('unmatched material falls back to generic with a warning', () => {
  const e = calculateEstimate(scope, 'Carpenter', '35242');
  const fake = e.materials.find((m) => m.item === 'Unobtanium flux capacitor');
  assert.ok(fake, 'fallback line present');
  assert.equal(fake!.matchType, 'fallback_generic');
  assert.match(fake!.note ?? '', /verify with supplier/i);
  assert.ok(e.diagnostics.materials.fallback >= 1);
});

console.log(`\n${passed} checks passed`);
