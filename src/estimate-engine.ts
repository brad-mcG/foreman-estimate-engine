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

/**
 * Compute a simple word-overlap fuzzy score between 0 and 1.
 * Words shorter than 3 chars are ignored.
 */
function fuzzyScore(query: string, target: string): number {
  const qWords = query.toLowerCase().split(/[\s,\/\-\+]+/).filter((w) => w.length >= 3);
  const tWords = target.toLowerCase().split(/[\s,\/\-\+]+/).filter((w) => w.length >= 3);
  if (qWords.length === 0) return 0;
  let matches = 0;
  for (const qw of qWords) {
    for (const tw of tWords) {
      if (tw.includes(qw) || qw.includes(tw)) {
        matches++;
        break;
      }
    }
  }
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
  const desc = itemDescription.toLowerCase();
  // Score each rate by keyword overlap
  let best: EquipmentRate | null = null;
  let bestHits = 0;
  for (const rate of rates) {
    const hits = rate.keywords.filter((kw) => desc.includes(kw)).length;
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
    const baseUnitPrice = baseline ? baseline.price : 50;
    const unitPrice = baseUnitPrice * matMult;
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
