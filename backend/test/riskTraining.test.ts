import { describe, expect, it } from 'vitest';
import { auc, parseTrainingCsv, syntheticRows, trainRiskModel } from '../src/services/riskTraining.js';
import { DEFAULT_RISK_WEIGHTS, getRiskWeights, scoreRisk, setRiskWeights } from '../src/services/scoring.js';

describe('risk model training', () => {
  it('AUC', () => {
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
    expect(auc([0.1, 0.9], [0, 1])).toBe(1);
  });

  it('recovers the direction and rough size of known weights', () => {
    const truth = { intercept: -2, late_opening: 3, bvas_failures: 2, flooded_prior: 1, distance: 0, low_pvc: 0 };
    const r = trainRiskModel(syntheticRows(4000, truth), { l2: 0 });
    expect(r.weights.late_opening).toBeGreaterThan(2);
    expect(r.weights.bvas_failures).toBeGreaterThan(1.2);
    expect(r.weights.late_opening).toBeGreaterThan(r.weights.flooded_prior);
    expect(Math.abs(r.weights.distance)).toBeLessThan(0.6);
    expect(r.holdout!.auc).toBeGreaterThan(0.7);
    // modifiers are not fitted
    expect(r.weights.flood_forecast).toBe(DEFAULT_RISK_WEIGHTS.flood_forecast);
  });

  it('parses CSV and rejects missing columns', () => {
    const rows = parseTrainingCsv('inec_pu_code,hist_late_opening_rate,bvas_failures_prior,flooded_prior,distance_km,ward_pvc_coverage_pct,opened_late\nX,0.5,2,yes,12,61,1\n');
    expect(rows[0]).toEqual({ histLateOpeningRate: 0.5, bvasFailuresPrior: 2, floodedPrior: true, distanceToCollationKm: 12, wardPvcCoveragePct: 61, label: 1 });
    expect(() => parseTrainingCsv('a,b\n1,2')).toThrow(/missing columns/);
  });

  it('loaded weights change scoring; invalid weights are refused', () => {
    const input = { histLateOpeningRate: 0.5, bvasFailuresPrior: 1, floodedPrior: false, distanceToCollationKm: 5, wardPvcCoveragePct: 70, floodRiskForecast: 0, insecurityLevel: 0 };
    const before = scoreRisk(input).score;
    try {
      setRiskWeights({ late_opening: 6 });
      expect(scoreRisk(input).score).toBeGreaterThan(before);
      expect(() => setRiskWeights({ nope: 1 } as never)).toThrow();
    } finally {
      setRiskWeights(DEFAULT_RISK_WEIGHTS);
    }
    expect(getRiskWeights()).toEqual(DEFAULT_RISK_WEIGHTS);
  });
});
