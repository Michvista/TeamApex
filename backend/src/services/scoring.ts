/**
 * Pure scoring functions. No I/O here, so they are unit tested directly
 * and the weights stay readable in one place.
 */

export type Band = 'red' | 'amber' | 'green';

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// Readiness (Gap Map, Phase 1) and Ward Report Card bands: higher is better
// ---------------------------------------------------------------------------
export const READINESS_BANDS = { green: 80, amber: 65 } as const;

export function readinessBand(score: number): Band {
  if (score >= READINESS_BANDS.green) return 'green';
  if (score >= READINESS_BANDS.amber) return 'amber';
  return 'red';
}

export interface ReadinessInput {
  registeredVoters: number;
  pvcCollectedEst: number;
  historicalTurnoutPct: number;
  unitCount: number;
  relocatedUnitCount: number;
}

export function pvcCoverage(registered: number, collected: number): number {
  if (registered <= 0) return 0;
  return round1(clamp((collected / registered) * 100));
}

/**
 * Combined readiness: mostly PVC coverage, informed by historical turnout,
 * penalised when units have moved (voters may not know their new unit).
 */
export function readinessScore(i: ReadinessInput): number {
  const coverage = pvcCoverage(i.registeredVoters, i.pvcCollectedEst);
  const relocatedShare = i.unitCount > 0 ? i.relocatedUnitCount / i.unitCount : 0;
  return round1(clamp(0.8 * coverage + 0.2 * i.historicalTurnoutPct - 10 * relocatedShare));
}

// ---------------------------------------------------------------------------
// Failure Forecast (Phase 2): higher is worse
// ---------------------------------------------------------------------------
export function riskBand(score: number): Band {
  if (score >= 60) return 'red';
  if (score >= 35) return 'amber';
  return 'green';
}

export interface RiskInput {
  histLateOpeningRate: number; // 0..1
  bvasFailuresPrior: number;
  floodedPrior: boolean;
  distanceToCollationKm: number | null;
  wardPvcCoveragePct: number; // 0..100
  floodRiskForecast: number; // 0..1 (weather API)
  insecurityLevel: number; // 0..1 (CSO / open source)
}

export type RiskFactorKey =
  | 'late_opening'
  | 'bvas_failures'
  | 'flooded_prior'
  | 'distance'
  | 'low_pvc'
  | 'flood_forecast'
  | 'insecurity';

export interface RiskFactor {
  key: RiskFactorKey;
  points: number;
  reason: string;
}

export interface RiskResult {
  score: number;
  band: Band;
  factors: RiskFactor[]; // all non-zero, sorted desc
  top: RiskFactor[]; // top two
}

/**
 * Logistic baseline. These defaults are hand-set placeholders. Each election
 * cycle `npm run risk:train` fits the logistic weights on historical INEC data
 * and writes a JSON file, which is loaded via RISK_WEIGHTS_FILE (frozen between
 * elections, Build Doc §7.1).
 */
export const DEFAULT_RISK_WEIGHTS = {
  intercept: -3.5,
  late_opening: 3.0, // High
  bvas_failures: 2.5, // High (per failure, saturates at 3)
  flooded_prior: 1.2, // Medium
  distance: 0.6, // Low (km / 30, saturates)
  low_pvc: 0.8, // Low ((100 - coverage)/100)
  // additive post-inference modifiers, in points
  flood_forecast: 12, // Medium
  insecurity: 15, // Medium
};

export type RiskWeights = typeof DEFAULT_RISK_WEIGHTS;
export const LOGISTIC_KEYS = ['late_opening', 'bvas_failures', 'flooded_prior', 'distance', 'low_pvc'] as const;
export type LogisticKey = (typeof LOGISTIC_KEYS)[number];

let activeWeights: RiskWeights = { ...DEFAULT_RISK_WEIGHTS };
export const getRiskWeights = (): RiskWeights => activeWeights;
export function setRiskWeights(w: Partial<RiskWeights>) {
  for (const [k, v] of Object.entries(w)) {
    if (!(k in DEFAULT_RISK_WEIGHTS) || typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid risk weight ${k}`);
  }
  activeWeights = { ...DEFAULT_RISK_WEIGHTS, ...w };
}

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Feature transform shared by scoring and training, so they can never drift apart. */
export function riskFeatures(i: Pick<RiskInput, 'histLateOpeningRate' | 'bvasFailuresPrior' | 'floodedPrior' | 'distanceToCollationKm' | 'wardPvcCoveragePct'>): Record<LogisticKey, number> {
  return {
    late_opening: clamp(i.histLateOpeningRate, 0, 1),
    bvas_failures: Math.min(3, Math.max(0, i.bvasFailuresPrior)) / 3,
    flooded_prior: i.floodedPrior ? 1 : 0,
    distance: Math.min(1, Math.max(0, (i.distanceToCollationKm ?? 0) / 30)),
    low_pvc: clamp(100 - i.wardPvcCoveragePct) / 100,
  };
}

function reasonFor(key: RiskFactorKey, i: RiskInput): string {
  switch (key) {
    case 'late_opening':
      return `opened late in ${Math.round(i.histLateOpeningRate * 100)}% of past elections`;
    case 'bvas_failures':
      return i.bvasFailuresPrior === 1 ? 'BVAS failed or was replaced last time' : `BVAS failed or was replaced ${i.bvasFailuresPrior} times before`;
    case 'flooded_prior':
      return 'flooded during a previous election';
    case 'distance':
      return `far from the INEC collation centre (${Math.round(i.distanceToCollationKm ?? 0)} km)`;
    case 'low_pvc':
      return `low PVC collection in the ward (${Math.round(i.wardPvcCoveragePct)}%)`;
    case 'flood_forecast':
      return 'heavy rain forecast for election day';
    case 'insecurity':
      return 'recent road access or security reports nearby';
  }
}

export function scoreRisk(i: RiskInput, w: RiskWeights = activeWeights): RiskResult {
  const x = riskFeatures(i);
  const terms = LOGISTIC_KEYS.map((k) => ({ key: k, v: w[k] * x[k] }));
  const z = w.intercept + terms.reduce((s, t) => s + t.v, 0);
  const floor = sigmoid(w.intercept) * 100;
  const base = sigmoid(z) * 100;

  // Attribute (base - floor) to the logistic terms in proportion to their logit contribution.
  const sumV = terms.reduce((s, t) => s + t.v, 0);
  const factors: RiskFactor[] = terms
    .filter((t) => t.v > 0)
    .map((t) => ({ key: t.key, points: sumV > 0 ? ((base - floor) * t.v) / sumV : 0, reason: '' }));

  const floodPts = w.flood_forecast * clamp(i.floodRiskForecast, 0, 1);
  const insecPts = w.insecurity * clamp(i.insecurityLevel, 0, 1);
  if (floodPts > 0) factors.push({ key: 'flood_forecast', points: floodPts, reason: '' });
  if (insecPts > 0) factors.push({ key: 'insecurity', points: insecPts, reason: '' });

  const score = Math.round(clamp(base + floodPts + insecPts));
  for (const f of factors) {
    f.points = round1(f.points);
    f.reason = reasonFor(f.key, i);
  }
  factors.sort((a, b) => b.points - a.points);
  return { score, band: riskBand(score), factors, top: factors.slice(0, 2) };
}

/** Human-readable explanation, e.g. "Risk: 74/100. Main reasons: (1) ..., (2) ..." */
export function explainRisk(r: Pick<RiskResult, 'score' | 'top'>): string {
  if (!r.top.length) return `Risk: ${r.score}/100. No major risk factors.`;
  return `Risk: ${r.score}/100. Main reasons: ${r.top.map((f, n) => `(${n + 1}) ${f.reason}`).join(', ')}.`;
}

/** Minutes before official poll-open time the voter should arrive. */
export function arrivalLeadMinutes(band: Band): number {
  return band === 'red' ? 30 : band === 'amber' ? 0 : -60;
}

// ---------------------------------------------------------------------------
// Ward Report Card (§11)
// ---------------------------------------------------------------------------
export const REPORT_WEIGHTS = { readiness: 0.4, opening: 0.35, turnout: 0.25 } as const;
/** Opening delay at which the opening component reaches zero. */
export const OPENING_ZERO_AT_MINUTES = 180;

export function openingScore(avgOpeningMinutes: number): number {
  return round1(clamp(100 * (1 - Math.max(0, avgOpeningMinutes) / OPENING_ZERO_AT_MINUTES)));
}

export interface ReportInput {
  readiness: number;
  avgOpeningMinutes: number | null;
  turnoutPct: number | null;
}

export interface ReportScore {
  score: number;
  band: Band;
  components: { readiness: number; opening: number | null; turnout: number | null };
  /** weights actually applied (re-normalised when a component is not yet available) */
  weights: { readiness: number; opening: number; turnout: number };
}

export function reportCardScore(i: ReportInput): ReportScore {
  const opening = i.avgOpeningMinutes == null ? null : openingScore(i.avgOpeningMinutes);
  const parts: [keyof typeof REPORT_WEIGHTS, number | null][] = [
    ['readiness', i.readiness],
    ['opening', opening],
    ['turnout', i.turnoutPct],
  ];
  const available = parts.filter(([, v]) => v != null) as [keyof typeof REPORT_WEIGHTS, number][];
  const totalW = available.reduce((s, [k]) => s + REPORT_WEIGHTS[k], 0);
  const weights = { readiness: 0, opening: 0, turnout: 0 };
  let score = 0;
  for (const [k, v] of available) {
    weights[k] = REPORT_WEIGHTS[k] / totalW;
    score += weights[k] * v;
  }
  score = round1(clamp(score));
  return {
    score,
    band: readinessBand(score),
    components: { readiness: i.readiness, opening, turnout: i.turnoutPct },
    weights,
  };
}
