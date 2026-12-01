/**
 * Fits the logistic baseline of the Failure Forecast (Build Doc §7.1) on
 * historical polling-unit data. Label = the unit opened late (or had a BVAS
 * failure) in that election. Weather and insecurity stay additive modifiers
 * and are not fitted here.
 */
import { LOGISTIC_KEYS, getRiskWeights, riskFeatures, sigmoid, type LogisticKey, type RiskInput, type RiskWeights } from './scoring.js';

export type TrainingRow = Pick<RiskInput, 'histLateOpeningRate' | 'bvasFailuresPrior' | 'floodedPrior' | 'distanceToCollationKm' | 'wardPvcCoveragePct'> & {
  label: 0 | 1;
};

export interface TrainOptions {
  epochs?: number;
  learningRate?: number;
  l2?: number;
  /** fraction held out for evaluation */
  holdout?: number;
  seed?: number;
}

export interface Metrics {
  n: number;
  logLoss: number;
  accuracy: number;
  auc: number;
}

export interface TrainResult {
  weights: RiskWeights;
  train: Metrics;
  holdout: Metrics | null;
  baselineHoldout: Metrics | null;
}

const vec = (r: TrainingRow) => {
  const f = riskFeatures(r);
  return LOGISTIC_KEYS.map((k) => f[k]);
};

function predict(w: { intercept: number } & Record<LogisticKey, number>, x: number[]) {
  return sigmoid(w.intercept + LOGISTIC_KEYS.reduce((s, k, j) => s + w[k] * x[j]!, 0));
}

/** Rank-based AUC (Mann-Whitney), ties averaged. */
export function auc(scores: number[], labels: number[]): number {
  const idx = scores.map((s, i) => ({ s, y: labels[i]! })).sort((a, b) => a.s - b.s);
  let rankSumPos = 0;
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]!.s === idx[i]!.s) j++;
    const avgRank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) if (idx[k]!.y === 1) rankSumPos += avgRank;
    i = j + 1;
  }
  const pos = labels.filter((y) => y === 1).length;
  const neg = labels.length - pos;
  if (!pos || !neg) return NaN;
  return (rankSumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

export function evaluate(w: RiskWeights, rows: TrainingRow[]): Metrics {
  const p = rows.map((r) => predict(w, vec(r)));
  const y = rows.map((r) => r.label);
  const eps = 1e-12;
  const logLoss = -p.reduce((s, pi, i) => s + (y[i] ? Math.log(pi + eps) : Math.log(1 - pi + eps)), 0) / rows.length;
  const accuracy = p.filter((pi, i) => (pi >= 0.5 ? 1 : 0) === y[i]).length / rows.length;
  const r4 = (n: number) => Math.round(n * 10000) / 10000;
  return { n: rows.length, logLoss: r4(logLoss), accuracy: r4(accuracy), auc: r4(auc(p, y)) };
}

function shuffle<T>(a: T[], seed: number): T[] {
  let s = seed || 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Full-batch gradient descent with L2 on the slopes (not the intercept). */
export function trainRiskModel(rows: TrainingRow[], opts: TrainOptions = {}): TrainResult {
  const { epochs = 3000, learningRate = 0.5, l2 = 0.01, holdout = 0.2, seed = 7 } = opts;
  if (rows.length < 20) throw new Error(`Need at least 20 rows to train, got ${rows.length}`);
  const shuffled = shuffle(rows, seed);
  const nHold = holdout > 0 ? Math.max(1, Math.round(rows.length * holdout)) : 0;
  const test = shuffled.slice(0, nHold);
  const train = shuffled.slice(nHold);
  if (!train.some((r) => r.label === 1) || !train.some((r) => r.label === 0)) throw new Error('Training data needs both late and on-time units');

  const X = train.map(vec);
  const Y = train.map((r) => r.label);
  const base = getRiskWeights();
  let b = 0;
  const w = LOGISTIC_KEYS.map(() => 0);
  for (let e = 0; e < epochs; e++) {
    let gb = 0;
    const gw = w.map(() => 0);
    for (let i = 0; i < X.length; i++) {
      const z = b + w.reduce((s, wj, j) => s + wj * X[i]![j]!, 0);
      const err = sigmoid(z) - Y[i]!;
      gb += err;
      for (let j = 0; j < w.length; j++) gw[j]! += err * X[i]![j]!;
    }
    b -= (learningRate * gb) / X.length;
    for (let j = 0; j < w.length; j++) w[j]! -= learningRate * (gw[j]! / X.length + l2 * w[j]!);
  }
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const weights: RiskWeights = { ...base, intercept: round(b) };
  LOGISTIC_KEYS.forEach((k, j) => (weights[k] = round(w[j]!)));
  return {
    weights,
    train: evaluate(weights, train),
    holdout: test.length ? evaluate(weights, test) : null,
    baselineHoldout: test.length ? evaluate(base, test) : null,
  };
}

// --- CSV ---------------------------------------------------------------------
export const CSV_COLUMNS = ['hist_late_opening_rate', 'bvas_failures_prior', 'flooded_prior', 'distance_km', 'ward_pvc_coverage_pct', 'opened_late'] as const;

const truthy = (v: string) => ['1', 'true', 'yes', 'y'].includes(v.trim().toLowerCase());

/** Simple header-based CSV (no quoted commas). Extra columns, e.g. inec_pu_code, are ignored. */
export function parseTrainingCsv(text: string): TrainingRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const header = lines.shift()?.split(',').map((h) => h.trim().toLowerCase()) ?? [];
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`CSV missing columns: ${missing.join(', ')}`);
  const col = (cells: string[], name: string) => cells[header.indexOf(name)]?.trim() ?? '';
  return lines.map((line, n) => {
    const c = line.split(',');
    const num = (name: string) => {
      const v = Number(col(c, name));
      if (!Number.isFinite(v)) throw new Error(`Row ${n + 2}: "${name}" is not a number`);
      return v;
    };
    return {
      histLateOpeningRate: num('hist_late_opening_rate'),
      bvasFailuresPrior: num('bvas_failures_prior'),
      floodedPrior: truthy(col(c, 'flooded_prior')),
      distanceToCollationKm: num('distance_km'),
      wardPvcCoveragePct: num('ward_pvc_coverage_pct'),
      label: truthy(col(c, 'opened_late')) ? 1 : 0,
    };
  });
}

/** Synthetic rows drawn from a known model, for dry runs and tests only. */
export function syntheticRows(n: number, truth: Partial<RiskWeights> = {}, seed = 11): TrainingRow[] {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const w = { ...getRiskWeights(), ...truth };
  return Array.from({ length: n }, () => {
    const row = {
      histLateOpeningRate: rnd(),
      bvasFailuresPrior: Math.floor(rnd() * 4),
      floodedPrior: rnd() < 0.2,
      distanceToCollationKm: rnd() * 40,
      wardPvcCoveragePct: 40 + rnd() * 60,
    };
    const p = predict(w, vec({ ...row, label: 0 }));
    return { ...row, label: (rnd() < p ? 1 : 0) as 0 | 1 };
  });
}
