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

/** Mean unit risk for the Phase 2 overlay. */
export async function recomputeWardRisk(wardId: string) {
  const agg = await prisma.pollingUnit.aggregate({ where: { wardId, riskScore: { not: null } }, _avg: { riskScore: true } });
  const risk = agg._avg.riskScore == null ? null : Math.round(agg._avg.riskScore * 10) / 10;
  return prisma.ward.update({ where: { id: wardId }, data: { riskScore: risk } });
}
