import { describe, expect, it } from 'vitest';
import {
  explainRisk,
  openingScore,
  pvcCoverage,
  readinessBand,
  readinessScore,
  reportCardScore,
  riskBand,
  scoreRisk,
} from '../src/services/scoring.js';

describe('readiness', () => {
  it('computes PVC coverage', () => {
    expect(pvcCoverage(1000, 610)).toBe(61);
    expect(pvcCoverage(0, 10)).toBe(0);
  });

  it('flags a 61% coverage ward red (demo scene 1)', () => {
    const s = readinessScore({ registeredVoters: 1000, pvcCollectedEst: 610, historicalTurnoutPct: 45, unitCount: 5, relocatedUnitCount: 0 });
    expect(readinessBand(s)).toBe('red');
  });

  it('penalises relocated units', () => {
    const base = { registeredVoters: 1000, pvcCollectedEst: 800, historicalTurnoutPct: 50, unitCount: 4 };
    expect(readinessScore({ ...base, relocatedUnitCount: 2 })).toBeLessThan(readinessScore({ ...base, relocatedUnitCount: 0 }));
  });
});

describe('risk', () => {
  const quiet = {
    histLateOpeningRate: 0,
    bvasFailuresPrior: 0,
    floodedPrior: false,
    distanceToCollationKm: 1,
    wardPvcCoveragePct: 90,
    floodRiskForecast: 0,
    insecurityLevel: 0,
  };

  it('scores a quiet unit green', () => {
    const r = scoreRisk(quiet);
    expect(r.band).toBe('green');
    expect(r.score).toBeLessThan(35);
  });

  it('scores a troubled unit red with explainable top-two factors', () => {
    const r = scoreRisk({ ...quiet, histLateOpeningRate: 0.3, bvasFailuresPrior: 2, floodedPrior: true, distanceToCollationKm: 12, wardPvcCoveragePct: 61 });
    expect(r.score).toBeGreaterThanOrEqual(60);
    expect(r.band).toBe('red');
    expect(r.top).toHaveLength(2);
    expect(r.top.map((f) => f.key)).toEqual(['bvas_failures', 'flooded_prior']);
    expect(explainRisk(r)).toMatch(/^Risk: \d+\/100\. Main reasons: \(1\) .+, \(2\) .+\.$/);
  });

  it('applies weather and insecurity as additive modifiers', () => {
    const a = scoreRisk(quiet).score;
    const b = scoreRisk({ ...quiet, floodRiskForecast: 1, insecurityLevel: 1 }).score;
    expect(b - a).toBeGreaterThanOrEqual(26);
    expect(scoreRisk({ ...quiet, floodRiskForecast: 1, insecurityLevel: 1, histLateOpeningRate: 1, bvasFailuresPrior: 9, floodedPrior: true }).score).toBeLessThanOrEqual(100);
  });

  it('bands', () => {
    expect(riskBand(68)).toBe('red');
    expect(riskBand(40)).toBe('amber');
    expect(riskBand(10)).toBe('green');
  });
});

describe('report card', () => {
  it('reproduces demo scene 6: readiness 74, opening 44 min, turnout 61 => amber', () => {
    const r = reportCardScore({ readiness: 74, avgOpeningMinutes: 44, turnoutPct: 61 });
    expect(r.band).toBe('amber');
    expect(r.score).toBeCloseTo(71.3, 0);
  });

  it('re-normalises weights before turnout is published', () => {
    const r = reportCardScore({ readiness: 80, avgOpeningMinutes: 0, turnoutPct: null });
    expect(r.weights.turnout).toBe(0);
    expect(r.weights.readiness + r.weights.opening).toBeCloseTo(1);
    expect(r.score).toBeGreaterThan(80);
  });

  it('opening score degrades to zero at 3 hours', () => {
    expect(openingScore(0)).toBe(100);
    expect(openingScore(180)).toBe(0);
    expect(openingScore(400)).toBe(0);
  });
});

describe('ward risk', async () => {
  const { wardRiskFromUnits } = await import('../src/services/wards.js');
  it('uses the riskiest quarter of units, so a cluster is not averaged away', () => {
    expect(wardRiskFromUnits([69, 57, 48, 44, 38, 20, 15, 12, 10, 9, 8, 7, 7, 6, 6])).toBe(54.5);
    expect(wardRiskFromUnits([10])).toBe(10);
    expect(wardRiskFromUnits([])).toBeNull();
  });
});
