/**
 * "Where Materials Dey" Tracker (Build Doc §5 Feature 3.1, §8 offline queue).
 */
import type { Channel, FieldReporter, PollingUnit, UnitStatusValue } from '@prisma/client';
import { env } from '../config/env.js';
import { badRequest } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { formatLocalTime } from '../lib/time.js';
import { enqueueNudge, enqueueStatusChanged } from '../queues/index.js';
import { activeElection } from './elections.js';
import type { TemplateKey } from './templates.js';

export type TapStatus = Exclude<UnitStatusValue, 'unknown'>;
export const TAP_STATUSES: TapStatus[] = ['materials_arrived', 'bvas_ok', 'voting_started', 'problem'];

export const STATUS_LABELS: Record<UnitStatusValue, { pcm: string; en: string }> = {
  unknown: { pcm: 'No update yet', en: 'No update yet' },
  materials_arrived: { pcm: 'Materials don land', en: 'Materials have arrived' },
  bvas_ok: { pcm: 'BVAS dey work', en: 'BVAS is working' },
  voting_started: { pcm: 'Voting don start', en: 'Voting has started' },
  problem: { pcm: 'Problem dey', en: 'Problem reported' },
};

/** A tap is "late" when it reaches us more than this long after it was made. */
const LATE_THRESHOLD_MS = 2 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export interface TapInput {
  status: TapStatus;
  channel: Channel;
  /** device time of the tap (ISO). Defaults to now. */
  clientTimestamp?: string;
  /** client-generated idempotency key for offline replays */
  clientId?: string;
}

export interface TapResult {
  id: string;
  duplicate: boolean;
  syncedLate: boolean;
  appliedToUnit: boolean;
  timestamp: Date;
}

export async function recordTap(reporter: Pick<FieldReporter, 'id' | 'unitId' | 'verified'>, input: TapInput, now = new Date()): Promise<TapResult> {
  if (!reporter.verified) throw badRequest('Reporter is not verified yet');

  if (input.clientId) {
    const dup = await prisma.unitStatus.findUnique({ where: { clientId: input.clientId } });
    if (dup) return { id: dup.id, duplicate: true, syncedLate: dup.syncedLate, appliedToUnit: false, timestamp: dup.timestamp };
  }

  let ts = input.clientTimestamp ? new Date(input.clientTimestamp) : now;
  if (Number.isNaN(ts.getTime())) throw badRequest('Invalid clientTimestamp');
  if (ts.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw badRequest('clientTimestamp is in the future');
  if (ts > now) ts = now;
  const ageMs = now.getTime() - ts.getTime();
  if (ageMs > env.LATE_SYNC_MAX_HOURS * 3600 * 1000) {
    throw badRequest(`Submissions older than ${env.LATE_SYNC_MAX_HOURS} hours are not accepted`);
  }
  const syncedLate = ageMs > LATE_THRESHOLD_MS;

  const unit = await prisma.pollingUnit.findUniqueOrThrow({ where: { id: reporter.unitId } });
  const election = await activeElection();

  // Geotag = the polling unit's own coordinates, never the reporter's GPS track (§12).
  const row = await prisma.unitStatus.create({
    data: {
      unitId: unit.id,
      reporterId: reporter.id,
      electionId: election?.id ?? null,
      status: input.status,
      timestamp: ts,
      receivedAt: now,
      lat: unit.lat,
      lng: unit.lng,
      syncedLate,
      channel: input.channel,
      clientId: input.clientId ?? null,
    },
  });

  // Only the newest tap (by submission time) drives the unit's current status.
  const isNewest = !unit.statusUpdatedAt || ts >= unit.statusUpdatedAt;
  const votingStartedAt =
    input.status === 'voting_started' && (!unit.votingStartedAt || ts < unit.votingStartedAt) ? ts : unit.votingStartedAt;

  let applied = false;
  if (isNewest || votingStartedAt !== unit.votingStartedAt) {
    const updated = await prisma.pollingUnit.update({
      where: { id: unit.id },
      data: {
        ...(isNewest ? { currentStatus: input.status, statusUpdatedAt: ts } : {}),
        votingStartedAt,
      },
    });
    await cacheUnitStatus(updated);
    applied = isNewest;
    if (isNewest && unit.currentStatus !== input.status) {
      await enqueueStatusChanged(unit.id, input.status, ts.toISOString());
    }
  }
  return { id: row.id, duplicate: false, syncedLate, appliedToUnit: applied, timestamp: ts };
}

// --- read side ----------------------------------------------------------------
export interface UnitStatusView {
  inecPuCode: string;
  name: string;
  status: UnitStatusValue;
  label: string;
  /** submission timestamp of the latest tap (never the sync time) */
  lastConfirmedAt: string | null;
  votingStartedAt: string | null;
  /** true when no update for STALE_STATUS_MINUTES: show "Last confirmed at [time]" */
  stale: boolean;
}

const cacheKey = (code: string) => `unit:status:${code}`;

async function cacheUnitStatus(u: PollingUnit) {
  await redis.set(
    cacheKey(u.inecPuCode),
    JSON.stringify({
      inecPuCode: u.inecPuCode,
      name: u.name,
      status: u.currentStatus,
      lastConfirmedAt: u.statusUpdatedAt?.toISOString() ?? null,
      votingStartedAt: u.votingStartedAt?.toISOString() ?? null,
    }),
    'EX',
    24 * 3600,
  );
}

function toView(raw: Omit<UnitStatusView, 'stale' | 'label'>, now: Date, lang: 'en' | 'pcm' = 'pcm'): UnitStatusView {
  const last = raw.lastConfirmedAt ? new Date(raw.lastConfirmedAt) : null;
  const stale = !last || now.getTime() - last.getTime() > env.STALE_STATUS_MINUTES * 60000;
  return { ...raw, label: STATUS_LABELS[raw.status][lang], stale };
}

/** Sub-100ms path for USSD: Redis first, Postgres on miss. */
export async function getUnitStatus(inecPuCode: string, now = new Date(), lang: 'en' | 'pcm' = 'pcm'): Promise<UnitStatusView | null> {
  const cached = await redis.get(cacheKey(inecPuCode));
  if (cached) return toView(JSON.parse(cached), now, lang);
  const u = await prisma.pollingUnit.findUnique({ where: { inecPuCode } });
  if (!u) return null;
  await cacheUnitStatus(u);
  return toView(
    {
      inecPuCode: u.inecPuCode,
      name: u.name,
      status: u.currentStatus,
      lastConfirmedAt: u.statusUpdatedAt?.toISOString() ?? null,
      votingStartedAt: u.votingStartedAt?.toISOString() ?? null,
    },
    now,
    lang,
  );
}

export function describeStatus(v: UnitStatusView): string {
  if (!v.lastConfirmedAt) return `${v.name}: no update yet.`;
  const at = formatLocalTime(new Date(v.lastConfirmedAt));
  return v.stale ? `${v.name}: last confirmed at ${at} - ${v.label}.` : `${v.name}: ${v.label} (${at}).`;
}

// --- fan-out to Buddies (Feature 3.2) ---------------------------------------------
const TEMPLATE_FOR: Record<TapStatus, TemplateKey> = {
  materials_arrived: 'status_materials_arrived',
  bvas_ok: 'status_bvas_ok',
  voting_started: 'status_voting_started',
  problem: 'status_problem',
};

/** Buddies whose (active) Rider votes at this unit. */
export async function buddiesForUnit(unitId: string) {
  const riders = await prisma.rider.findMany({
    where: { unitId, dissolvedAt: null, buddyId: { not: null }, buddy: { active: true } },
    select: { buddyId: true, name: true },
  });
  const byBuddy = new Map<string, string | null>();
  for (const r of riders) if (!byBuddy.has(r.buddyId!)) byBuddy.set(r.buddyId!, r.name);
  return [...byBuddy.entries()].map(([buddyId, riderName]) => ({ buddyId, riderName }));
}

export async function fanOutStatusChange(unitId: string, status: TapStatus, timestamp: Date) {
  const unit = await prisma.pollingUnit.findUniqueOrThrow({ where: { id: unitId } });
  const targets = await buddiesForUnit(unitId);
  for (const t of targets) {
    await enqueueNudge({
      buddyId: t.buddyId,
      unitId,
      trigger: 'status_update',
      templateKey: TEMPLATE_FOR[status],
      facts: { riderName: t.riderName, unitName: unit.name, status, time: formatLocalTime(timestamp), bring: 'PVC' },
      dedupKey: `status:${t.buddyId}:${unitId}:${status}`,
    });
  }
  return targets.length;
}
