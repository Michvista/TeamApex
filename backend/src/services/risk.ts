/**
 * Failure Forecast (Build Doc §4 Feature 2.1, §7.1) and Buddy Alerts (2.2).
 */
import { readFileSync } from 'node:fs';
import type { Election } from '@prisma/client';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { formatLocalTime } from '../lib/time.js';
import { floodRiskFor } from '../providers/weather.js';
import { enqueueNudge } from '../queues/index.js';
import { pollOpenAt } from './elections.js';
import { arrivalLeadMinutes, explainRisk, getRiskWeights, riskBand, scoreRisk, setRiskWeights, type RiskResult } from './scoring.js';
import { recomputeWardRisk } from './wards.js';

/** Load the cycle's frozen weights once at startup (fails loudly on a bad file). */
if (env.RISK_WEIGHTS_FILE) {
  const file = JSON.parse(readFileSync(env.RISK_WEIGHTS_FILE, 'utf8')) as { weights?: Record<string, number> };
  setRiskWeights(file.weights ?? (file as Record<string, number>));
  logger.info({ weights: getRiskWeights() }, 'loaded risk weights');
}

export interface StoredRisk extends RiskResult {
  explanation: string;
}

export async function scoreAllUnits(election: Election | null, opts: { fetchWeather?: boolean } = {}) {
  const units = await prisma.pollingUnit.findMany({ include: { ward: true } });
  const daysOut = election ? (election.date.getTime() - Date.now()) / 86400000 : Infinity;
  const fetchWeather = opts.fetchWeather ?? (daysOut <= 7 && daysOut >= -1);
  const wardIds = new Set<string>();

  for (const u of units) {
    let flood = u.floodRiskForecast;
    if (fetchWeather && election && u.lat != null && u.lng != null) {
      const f = await floodRiskFor(u.lat, u.lng, election.date);
      if (f != null) flood = f;
    }
    const r = scoreRisk({
      histLateOpeningRate: u.histLateOpeningRate,
      bvasFailuresPrior: u.bvasFailuresPrior,
      floodedPrior: u.floodedPrior,
      distanceToCollationKm: u.distanceToCollationKm,
      wardPvcCoveragePct: u.ward.pvcCoveragePct,
      floodRiskForecast: flood,
      insecurityLevel: u.insecurityLevel,
    });
    const stored: StoredRisk = { ...r, explanation: explainRisk(r) };
    await prisma.pollingUnit.update({
      where: { id: u.id },
      data: { riskScore: r.score, riskFactors: stored as unknown as object, floodRiskForecast: flood, riskComputedAt: new Date() },
    });
    await redis.set(`unit:risk:${u.id}`, JSON.stringify(stored), 'EX', 2 * 86400);
    wardIds.add(u.wardId);
  }
  for (const w of wardIds) await recomputeWardRisk(w);
  logger.info({ units: units.length }, 'risk scores updated');
  return units.length;
}

export async function getUnitRisk(unitId: string): Promise<StoredRisk | null> {
  const cached = await redis.get(`unit:risk:${unitId}`);
  if (cached) return JSON.parse(cached);
  const u = await prisma.pollingUnit.findUnique({ where: { id: unitId } });
  return (u?.riskFactors as unknown as StoredRisk) ?? null;
}

export function recommendedArrival(election: Election, score: number): Date {
  return new Date(pollOpenAt(election).getTime() - arrivalLeadMinutes(riskBand(score)) * 60000);
}

/**
 * Personalised briefing per Buddy-Rider pair, for the Rider's unit. Sent at
 * T-48h and on election morning (`round` keeps the two deliveries distinct).
 */
export async function sendRiskBriefings(election: Election, round: 't48' | 'morning') {
  const riders = await prisma.rider.findMany({
    where: { dissolvedAt: null, buddyId: { not: null }, unitId: { not: null }, buddy: { active: true } },
    include: { unit: { include: { ward: true } } },
  });
  let n = 0;
  for (const r of riders) {
    const risk = await getUnitRisk(r.unitId!);
    if (!risk) continue;
    const bring = ['PVC'];
    if (r.assistType === 'audio') bring.push('earphones');
    if (r.assistType === 'physical') bring.push('any walking aid');
    await enqueueNudge({
      buddyId: r.buddyId!,
      unitId: r.unitId,
      trigger: 'risk_alert',
      templateKey: 'risk_alert',
      facts: {
        riderName: r.name,
        unitName: r.unit!.name,
        score: risk.score,
        reasons: risk.top.map((f) => f.reason),
        arrival: formatLocalTime(recommendedArrival(election, risk.score)),
        office: r.unit!.ward.inecOfficePhone ?? undefined,
        bring: bring.join(', '),
      },
      dedupKey: `brief:${round}:${election.id}:${r.buddyId}:${r.unitId}`,
      dedupTtlSeconds: 4 * 86400,
    });
    n++;
  }
  return n;
}
