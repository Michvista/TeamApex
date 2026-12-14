import { prisma } from '../lib/prisma.js';
import { pvcCoverage, readinessScore } from './scoring.js';

/** Recompute a ward's PVC coverage and readiness from its aggregates. */
export async function recomputeWardReadiness(wardId: string) {
  const ward = await prisma.ward.findUniqueOrThrow({
    where: { id: wardId },
    include: { _count: { select: { units: true } } },
  });
  const relocated = await prisma.pollingUnit.count({ where: { wardId, relocated: true } });
  const coverage = pvcCoverage(ward.registeredVoters, ward.pvcCollectedEst);
  const readiness = readinessScore({
    registeredVoters: ward.registeredVoters,
    pvcCollectedEst: ward.pvcCollectedEst,
    historicalTurnoutPct: ward.historicalTurnoutPct,
    unitCount: ward._count.units,
    relocatedUnitCount: relocated,
  });
  return prisma.ward.update({
    where: { id: wardId },
    data: { pvcCoveragePct: coverage, readinessScore: readiness, relocatedUnitCount: relocated },
  });
}

/**
 * Ward risk for the Gap Map: the mean of the riskiest quarter of its units. A plain mean hides a
 * cluster of high-risk units among many quiet ones, and those clusters are where help is needed.
 */
export function wardRiskFromUnits(scores: number[]): number | null {
  if (!scores.length) return null;
  const top = [...scores].sort((a, b) => b - a).slice(0, Math.ceil(scores.length / 4));
  return Math.round((top.reduce((a, b) => a + b, 0) / top.length) * 10) / 10;
}

export async function recomputeWardRisk(wardId: string) {
  const units = await prisma.pollingUnit.findMany({ where: { wardId, riskScore: { not: null } }, select: { riskScore: true } });
  return prisma.ward.update({ where: { id: wardId }, data: { riskScore: wardRiskFromUnits(units.map((u) => u.riskScore!)) } });
}
