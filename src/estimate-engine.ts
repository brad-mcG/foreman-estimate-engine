/**
 * estimate-engine.ts
 *
 * Pure TypeScript pricing engine. Takes a scope JSON from the LLM
 * (quantities and descriptions only, NO prices) and returns a fully
 * priced EstimateData object using our baseline data files.
 *
 * Deterministic: same scope + trade + zip => same price every time.
 */

import materialsBaseline from '../data/materials-baseline.json';
import regionalMultipliers from '../data/regional-multipliers.json';
import equipmentRates from '../data/equipment-rates.json';

// ---------------------------------------------------------------------------
// Types: Scope (LLM output - no prices)
// ---------------------------------------------------------------------------

export interface ScopeMaterial {
  item: string;
  quantity: number;
  unit: string;
}

export interface ScopeLabor {
  trade: string;
  crewSize: number;
  days: number;
  description: string;
}

export interface ScopeEquipment {
  item: string;
  days?: number;
  trips?: number;
  description: string;
}

export interface ScopeSubcontractor {
  trade: string;
  scope: string;
  note?: string;
}

export interface ScopeData {
  ready: boolean;
  projectType: string;
  summary: string;
  assumptions: string[];
  risksAndNotes: string[];
  dontForget: string[];
  materials: ScopeMaterial[];
  labor: ScopeLabor[];
  equipment: ScopeEquipment[];
  subcontractors: ScopeSubcontractor[];
  tradesInvolved: string[];
}

// ---------------------------------------------------------------------------
// Types: Estimate output (fully priced)
// ---------------------------------------------------------------------------

export interface EstimateLineItem {
  item?: string;
  trade?: string;
  quantity?: string | number;
  unitPrice?: number;
  hours?: number;
  days?: number;
  crewSize?: number;
  rate?: number;
  dailyRate?: number;
  total: number;
  note?: string;
  description?: string;
  wastePercent?: number;
  variance?: string;
  matchType?: MatchType;
  matchConfidence?: number;
  matchSource?: string;
}

export type MatchType =
  | 'catalog_direct'
  | 'catalog_regional'
  | 'catalog_adjacent'
  | 'fallback_category'
  | 'fallback_generic';

export interface EstimateDiagnosticsSummary {
  matched: number;
  fallback: number;
  total: number;
  fallbackRatio: number;
}

export interface EstimateDiagnostics {
  materials: EstimateDiagnosticsSummary;
  labor: EstimateDiagnosticsSummary;
  equipment: EstimateDiagnosticsSummary;
  overall: EstimateDiagnosticsSummary;
}

export interface EstimateData {
  ready: boolean;
  projectType: string;
  summary: string;
  assumptions: string[];
  risksAndNotes: string[];
  dontForget: string[];
  tradesInvolved: string[];
  low: number;
  high: number;
  materials: EstimateLineItem[];
  labor: EstimateLineItem[];
  equipment: EstimateLineItem[];
  subcontractors: EstimateLineItem[];
  materialsSubtotal: number;
  laborSubtotal: number;
  equipmentSubtotal: number;
  subcontractorSubtotal: number;
  directCostTotal: number;
  overhead: number;
  overheadPercent: number;
  profitMargin: number;
  profitPercent: number;
  contingency: number;
  contingencyPercent: number;
  totalWithMargins: number;
  totalLow: number;
  totalHigh: number;
  diagnostics: EstimateDiagnostics;
}

// ---------------------------------------------------------------------------
// Internal data types mirroring JSON shape
// ---------------------------------------------------------------------------

interface BaselineMaterial {
  category: string;
  item: string;
  unit: string;
  price: number;
  volatility: string;
  notes: string;
}

interface BaselineLabor {
  trade: string;
  hourly_rate: number;
  unit: string;
  notes: string;
}

interface RegionEntry {
  metro: string;
  state: string;
  zip_prefixes: string[];
  overall_multiplier: number;
  material_multiplier: number;
  labor_multiplier: number;
}

interface EquipmentRate {
  item: string;
  dailyRate?: number;
  flatRate?: number;
  weeklyRate?: number;
  perTrip?: number;
  keywords: string[];
}

interface ScoredMatch<T> {
  match: T | null;
  score: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FILLER_WORDS = new Set(['and', 'the', 'for', 'with']);

/** The words of a name: lower-cased, three letters or more, filler words dropped. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !FILLER_WORDS.has(w));
}

/**
 * Two words match when they are equal, or when one begins with the other and the
 * shorter is either at least four letters long ("shingle" and "shingles", "tech"
 * and "technician") or a size with a digit in it ("2x4" and "2x4s", "2x8" and
 * "2x8x12"). A word that only sits inside another does not count. It used to,
 * and "Sand" then matched "Deck screws and fasteners" with full confidence
 * because "and" is inside "sand".
 */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return (short.length >= 4 || /\d/.test(short)) && long.startsWith(short);
}

/**
 * Word-overlap score between 0 and 1: the share of the query's words that are
 * found among the target's words.
 */
function fuzzyScore(query: string, target: string): number {
  const qWords = wordsOf(query);
  const tWords = wordsOf(target);
  if (qWords.length === 0) return 0;
  const matches = qWords.filter((qw) => tWords.some((tw) => sameWord(qw, tw))).length;
  return matches / qWords.length;
}

function getRegion(zipCode: string): { material_multiplier: number; labor_multiplier: number } {
  const prefix = (zipCode || '').slice(0, 3);
  const regions = regionalMultipliers.regions as RegionEntry[];
  const match = regions.find((r) => r.zip_prefixes.includes(prefix));
  if (match) {
    return {
      material_multiplier: match.material_multiplier,
      labor_multiplier: match.labor_multiplier,
    };
  }
  return { material_multiplier: 1.0, labor_multiplier: 1.0 };
}

function findBestMaterial(itemName: string): ScoredMatch<BaselineMaterial> {
  const items = materialsBaseline.materials as BaselineMaterial[];
  let best: BaselineMaterial | null = null;
  let bestScore = 0;
  for (const m of items) {
    const score = fuzzyScore(itemName, m.item);
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return {
    match: bestScore >= 0.25 ? best : null,
    score: bestScore,
  };
}

function findBestLabor(tradeName: string): ScoredMatch<BaselineLabor> {
  const items = materialsBaseline.labor as BaselineLabor[];
  let best: BaselineLabor | null = null;
  let bestScore = 0;
  for (const l of items) {
    const score = fuzzyScore(tradeName, l.trade);
    if (score > bestScore) {
      bestScore = score;
      best = l;
    }
  }
  if (bestScore >= 0.25 && best) {
    return { match: best, score: bestScore };
  }

  return {
    match: items.find((l) => l.trade === 'General Laborer') || items[0] || null,
    score: bestScore,
  };
}

function findBestEquipment(itemDescription: string): ScoredMatch<EquipmentRate> {
  const rates = equipmentRates.equipment as EquipmentRate[];
  const descWords = wordsOf(itemDescription);
  // Score each rate by how many of its keywords appear as whole words. A keyword
  // inside a longer word does not count ("dig" is inside "digital").
  let best: EquipmentRate | null = null;
  let bestHits = 0;
  for (const rate of rates) {
    const hits = rate.keywords.filter((kw) => descWords.some((w) => sameWord(w, kw))).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = rate;
    }
  }
  const keywordCount = best?.keywords?.length || 0;
  return {
    match: bestHits > 0 ? best : null,
    score: keywordCount > 0 ? bestHits / keywordCount : 0,
  };
}

function roundRatio(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function buildDiagnosticsSummary(matched: number, total: number): EstimateDiagnosticsSummary {
  const fallback = Math.max(total - matched, 0);
  return {
    matched,
    fallback,
    total,
    fallbackRatio: total > 0 ? roundRatio(fallback / total) : 0,
  };
}

function classifyMaterialMatch(
  baseline: BaselineMaterial | null,
  score: number,
  materialMultiplier: number,
): MatchType {
  if (!baseline) return 'fallback_generic';
  if (score >= 0.9) return materialMultiplier !== 1 ? 'catalog_regional' : 'catalog_direct';
  return 'catalog_adjacent';
}

function classifyLaborMatch(
  baseline: BaselineLabor | null,
  score: number,
  laborMultiplier: number,
): MatchType {
  if (!baseline) return 'fallback_generic';
  if (baseline.trade === 'General Laborer' && score < 0.25) {
    return 'fallback_category';
  }
  if (score >= 0.9) return laborMultiplier !== 1 ? 'catalog_regional' : 'catalog_direct';
  if (score >= 0.25) return 'catalog_adjacent';
  return 'fallback_category';
}

function classifyEquipmentMatch(rate: EquipmentRate | null, score: number): MatchType {
  if (!rate) return 'fallback_generic';
  if (score >= 0.9) return 'catalog_direct';
  return 'catalog_adjacent';
}

function isMatchedType(matchType: MatchType): boolean {
  return matchType === 'catalog_direct' || matchType === 'catalog_regional' || matchType === 'catalog_adjacent';
}

function getWastePercent(material: BaselineMaterial | null): number {
  if (!material) return 10;
  switch (material.category) {
    case 'Concrete': return 5;
    case 'Roofing': return 10;
    case 'Flooring': return 10;
    case 'Drywall': return 10;
    case 'Lumber': return 10;
    case 'Insulation': return 10;
    case 'Paint': return 10;
    default: return 5;
  }
}

const SKILLED_KEYWORDS = [
  'electrician', 'plumber', 'hvac', 'roofer', 'carpenter', 'framing',
  'tile', 'drywall', 'concrete', 'flooring', 'landscaper', 'painter',
  'welder', 'mechanic', 'crew', 'technician', 'installer', 'mason',
  'tree service', 'arborist',
];

function isSkilledTrade(trade: string): boolean {
  const t = trade.toLowerCase();
  return SKILLED_KEYWORDS.some((kw) => t.includes(kw));
}

// ---------------------------------------------------------------------------
// Checking a scope that came from outside
// ---------------------------------------------------------------------------

/**
 * What is wrong with a scope, as a list of readable problems. Empty when the
 * scope is safe to price: it has at least one line, it is not marked not ready,
 * every line has a name, and the numbers are usable.
 *
 * Run this on any scope that came from outside the program (a model's reply, a
 * request body) before pricing it. `calculateEstimate` does not check its input:
 * on its own it prices a negative quantity as a negative line, counts a zero or
 * unreadable quantity as 1, and throws on a line with no name.
 */
export function scopeProblems(scope: unknown): string[] {
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
  const aName = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  const aNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const positive = (v: unknown) => aNumber(v) && v > 0;
  const zeroOrMore = (v: unknown) => aNumber(v) && v >= 0;

  if (!isRecord(scope)) return ['the scope is not an object'];
  const problems: string[] = [];
  if (scope.ready === false) problems.push('the scope is marked not ready');

  // rules: field -> [check, what it must be]. A field named in `optional` may be
  // left out or sent as null. Returns how many rows the list has.
  const check = (
    list: string,
    rules: Record<string, [(v: unknown) => boolean, string]>,
    optional: string[] = [],
  ): number => {
    const rows = scope[list];
    if (rows === undefined || rows === null) return 0;
    if (!Array.isArray(rows)) {
      problems.push(`${list} must be a list`);
      return 0;
    }
    rows.forEach((row, i) => {
      if (!isRecord(row)) {
        problems.push(`${list}[${i}] must be an object`);
        return;
      }
      for (const [field, [ok, want]] of Object.entries(rules)) {
        if ((row[field] === undefined || row[field] === null) && optional.includes(field)) continue;
        if (!ok(row[field])) {
          problems.push(`${list}[${i}].${field} must be ${want}, got ${JSON.stringify(row[field])}`);
        }
      }
    });
    return rows.length;
  };

  const lines =
    check('materials', { item: [aName, 'a name'], quantity: [positive, 'a positive number'] }) +
    check('labor', {
      trade: [aName, 'a name'],
      crewSize: [positive, 'a positive number'],
      days: [positive, 'a positive number'],
    }) +
    // Equipment is counted in days or in trips, so either may be missing or zero.
    check(
      'equipment',
      { item: [aName, 'a name'], days: [zeroOrMore, 'zero or more'], trips: [zeroOrMore, 'zero or more'] },
      ['days', 'trips'],
    );
  check('subcontractors', { trade: [aName, 'a name'] });

  // An empty scope would "price" to $0 with a perfect match rate.
  if (lines === 0) problems.push('the scope has no material, labor or equipment lines');
  return problems;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export function calculateEstimate(
  scope: ScopeData,
  _trade: string,
  zipCode: string,
): EstimateData {
  const region = getRegion(zipCode);
  const matMult = region.material_multiplier;
  const laborMult = region.labor_multiplier;

  // --- Materials ---
  const materialLines: EstimateLineItem[] = (scope.materials || []).map((m) => {
    const { match: baseline, score } = findBestMaterial(m.item);
    // No catalog match: a flat $50 a unit. It is a placeholder, it IS included in
    // the total, and the line is tagged fallback_generic with a "verify" note.
    const baseUnitPrice = baseline ? baseline.price : 50;
    const unitPrice = baseUnitPrice * matMult;
    // Waste is added here and only here. The prompt asks the model for net
    // quantities, so the scope must not already contain it.
    const wastePercent = getWastePercent(baseline);
    const qty = Number(m.quantity) || 1;
    const total = Math.round(qty * unitPrice * (1 + wastePercent / 100));
    const matchType = classifyMaterialMatch(baseline, score, matMult);
    return {
      item: m.item,
      quantity: `${qty} ${m.unit}`,
      unitPrice: Math.round(unitPrice * 100) / 100,
      wastePercent,
      total,
      note: baseline ? undefined : 'Price estimated - verify with supplier',
      matchType,
      matchConfidence: roundRatio(score),
      matchSource: baseline?.item,
    };
  });

  // --- Labor ---
  const laborLines: EstimateLineItem[] = (scope.labor || []).map((l) => {
    const { match: baseline, score } = findBestLabor(l.trade);
    // Rates in baseline already include 30% burden per metadata notes
    const hourlyRate = (baseline?.hourly_rate || 33.6) * laborMult;
    const dailyRatePerPerson = hourlyRate * 8;

    // Apply daily minimums
    const skilled = isSkilledTrade(l.trade);
    const minDaily = skilled ? 300 : 150;
    const effectiveDailyRate = Math.max(dailyRatePerPerson, minDaily);

    const crewSize = Number(l.crewSize) || 1;
    const days = Number(l.days) || 1;
    const total = Math.round(effectiveDailyRate * crewSize * days);
    const matchType = classifyLaborMatch(baseline, score, laborMult);

    return {
      trade: l.trade,
      crewSize,
      days,
      dailyRate: Math.round(effectiveDailyRate),
      total,
      description: l.description,
      note: baseline && baseline.trade !== 'General Laborer'
        ? undefined
        : (isSkilledTrade(l.trade) ? 'Rate estimated - no exact match in baseline' : undefined),
      matchType,
      matchConfidence: roundRatio(score),
      matchSource: baseline?.trade,
    };
  });

  const laborSubtotal = laborLines.reduce((s, l) => s + l.total, 0);

  // --- Equipment ---
  const equipmentLines: EstimateLineItem[] = (scope.equipment || []).map((e) => {
    const { match: rate, score } = findBestEquipment(`${e.item} ${e.description || ''}`);
    let total: number;
    if (rate) {
      if (rate.dailyRate !== undefined) {
        total = rate.dailyRate * (Number(e.days) || 1);
      } else if (rate.flatRate !== undefined) {
        total = rate.flatRate;
      } else if (rate.weeklyRate !== undefined) {
        const weeks = Math.ceil((Number(e.days) || 7) / 7);
        total = rate.weeklyRate * weeks;
      } else if (rate.perTrip !== undefined) {
        total = rate.perTrip * (Number(e.trips) || 1);
      } else {
        total = Math.round(laborSubtotal * 0.04);
      }
    } else {
      // Fallback: 4% of labor cost, minimum $100
      total = Math.max(Math.round(laborSubtotal * 0.04), 100);
    }
    const matchType = classifyEquipmentMatch(rate, score);
    return {
      item: e.item,
      total: Math.round(total),
      note: e.description,
      matchType,
      matchConfidence: roundRatio(score),
      matchSource: rate?.item,
    };
  });

  // --- Subcontractors ---
  // Flag for quoting - we don't price these; contractor must get real bids
  const subLines: EstimateLineItem[] = (scope.subcontractors || []).map((s) => ({
    trade: s.trade,
    total: 0,
    description: s.scope,
    note: s.note || 'Get actual quote - price not included in total',
  }));

  // --- Totals ---
  const materialsSubtotal = materialLines.reduce((sum, m) => sum + m.total, 0);
  const equipmentSubtotal = equipmentLines.reduce((sum, e) => sum + e.total, 0);
  const subcontractorSubtotal = subLines.reduce((sum, s) => sum + s.total, 0);

  const directCostTotal = materialsSubtotal + laborSubtotal + equipmentSubtotal + subcontractorSubtotal;
  const overhead = Math.round(directCostTotal * 0.10);
  const profitMargin = Math.round(directCostTotal * 0.25);
  const contingency = Math.round(directCostTotal * 0.10);
  const totalWithMargins = directCostTotal + overhead + profitMargin + contingency;

  // Range: -10% / +10%, rounded to nearest $50
  const low = Math.round((totalWithMargins * 0.90) / 50) * 50;
  const high = Math.round((totalWithMargins * 1.10) / 50) * 50;

  const materialMatched = materialLines.filter((line) => isMatchedType(line.matchType || 'fallback_generic')).length;
  const laborMatched = laborLines.filter((line) => isMatchedType(line.matchType || 'fallback_generic')).length;
  const equipmentMatched = equipmentLines.filter((line) => isMatchedType(line.matchType || 'fallback_generic')).length;

  const diagnostics: EstimateDiagnostics = {
    materials: buildDiagnosticsSummary(materialMatched, materialLines.length),
    labor: buildDiagnosticsSummary(laborMatched, laborLines.length),
    equipment: buildDiagnosticsSummary(equipmentMatched, equipmentLines.length),
    overall: buildDiagnosticsSummary(
      materialMatched + laborMatched + equipmentMatched,
      materialLines.length + laborLines.length + equipmentLines.length,
    ),
  };

  return {
    ready: true,
    projectType: scope.projectType || 'Construction Project',
    summary: scope.summary || '',
    assumptions: scope.assumptions || [],
    risksAndNotes: scope.risksAndNotes || [],
    dontForget: scope.dontForget || [],
    tradesInvolved: scope.tradesInvolved || [],
    low,
    high,
    materials: materialLines,
    labor: laborLines,
    equipment: equipmentLines,
    subcontractors: subLines,
    materialsSubtotal,
    laborSubtotal,
    equipmentSubtotal,
    subcontractorSubtotal,
    directCostTotal,
    overhead,
    overheadPercent: 10,
    profitMargin,
    profitPercent: 25,
    contingency,
    contingencyPercent: 10,
    totalWithMargins,
    totalLow: low,
    totalHigh: high,
    diagnostics,
  };
}
