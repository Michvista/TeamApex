import type { Election } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { notFound } from '../lib/errors.js';
import { atLocalTime } from '../lib/time.js';

export async function activeElection(now = new Date()): Promise<Election | null> {
  const e = await prisma.election.findFirst({ where: { isActive: true }, orderBy: { date: 'desc' } });
  return e && inDemoWindow(e, now);
}

/** Lagos calendar date (YYYY-MM-DD) of an instant. */
export function lagosDate(d = new Date()): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
}

/**
 * Staging demo only: inside DEMO_WINDOW_START..DEMO_WINDOW_END, the demo election is treated as
 * happening today, so judges can try election-day features on any day of the window. Real
 * elections, production and dates outside the window are untouched.
 */
export function inDemoWindow(e: Election, now = new Date()): Election {
  const start = env.DEMO_WINDOW_START ?? e.date.toISOString().slice(0, 10);
  const end = env.DEMO_WINDOW_END;
  if (env.DEPLOY_ENV !== 'staging' || !end || !e.name.includes('(demo)')) return e;
  const today = lagosDate(now);
  if (today < start || today > end) return e;
  return { ...e, date: new Date(`${today}T00:00:00.000Z`) };
}

export async function requireActiveElection(): Promise<Election> {
  const e = await activeElection();
  if (!e) throw notFound('No active election configured');
  return e;
}

export function pollOpenAt(e: Election): Date {
  return atLocalTime(e.date, e.pollOpenTime);
}

/** Escalation threshold for a unit's state, honouring per-zone overrides. */
export function escalationThresholdAt(e: Election, state?: string): Date {
  const overrides = (e.escalationOverrides ?? {}) as Record<string, string>;
  const hhmm = (state && overrides[state]) || e.escalationThreshold;
  return atLocalTime(e.date, hhmm);
}

/** True while "now" is on the election's calendar day in Lagos. */
export function isElectionDay(e: Election, now = new Date()): boolean {
  const start = atLocalTime(e.date, '00:00');
  return now >= start && now.getTime() < start.getTime() + 24 * 3600 * 1000;
}

/**
 * Make an election the active one. Live unit state is per election, so nothing
 * carries over from a rehearsal or a previous election. Ward baselines for the
 * Last Mile Fund are captured here, at the start of the campaign.
 */
export async function activateElection(id: string) {
  const election = await prisma.$transaction(async (tx) => {
    await tx.election.updateMany({ where: { isActive: true, NOT: { id } }, data: { isActive: false } });
    return tx.election.update({ where: { id }, data: { isActive: true, activatedAt: new Date() } });
  });
  const { snapshotBaselines } = await import('./reportCard.js');
  await snapshotBaselines(election);
  return election;
}
