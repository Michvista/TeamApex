/**
 * "Where Materials Dey" Tracker (Build Doc §5 Feature 3.1, §8 offline queue).
 * Live unit state is per election (UnitElectionState), never on PollingUnit.
 */
import { Prisma, type Channel, type Election, type FieldReporter, type Language, type UnitStatusValue } from '@prisma/client';
import { env } from '../config/env.js';
import { badRequest } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { atLocalTime, formatLocalTime } from '../lib/time.js';
import { enqueueNudge, enqueueProblem, enqueueStatusChanged } from '../queues/index.js';
import { activeElection } from './elections.js';
import { reviewedFiles, reviewedText } from './i18n.js';
import type { TemplateKey } from './templates.js';
import { invalidateMicroCache } from '../lib/microCache.js';

export type TapStatus = Exclude<UnitStatusValue, 'unknown'>;
export const TAP_STATUSES: TapStatus[] = ['materials_arrived', 'bvas_ok', 'voting_started', 'problem'];

/** en + pcm reviewed; ha / yo / ig are drafts pending native-speaker review. */
export const STATUS_LABELS: Record<UnitStatusValue, Record<Language, string>> = {
  unknown: { en: 'No update yet', pcm: 'No update yet', ha: 'Babu labari tukuna', yo: 'Ko si iroyin sibe', ig: 'Enweghi ozi ugbu a' },
  materials_arrived: { en: 'Materials have arrived', pcm: 'Materials don land', ha: 'Kayan zabe sun iso', yo: 'Ohun elo idibo ti de', ig: 'Ngwa ntuli aka eruola' },
  bvas_ok: { en: 'BVAS is working', pcm: 'BVAS dey work', ha: 'BVAS na aiki', yo: 'BVAS n sise', ig: 'BVAS na-aru oru' },
  voting_started: { en: 'Voting has started', pcm: 'Voting don start', ha: 'An fara zabe', yo: 'Idibo ti bere', ig: 'Ntuli aka amalitela' },
  problem: { en: 'Problem reported', pcm: 'Problem dey', ha: 'An samu matsala', yo: 'Isoro wa', ig: 'Enwere nsogbu' },
};

for (const [lang, file] of Object.entries(reviewedFiles()) as [Language, NonNullable<ReturnType<typeof reviewedFiles>[Language]>][]) {
  for (const [status, e] of Object.entries(file.statusLabels ?? {})) {
    const row = STATUS_LABELS[status as UnitStatusValue];
    if (row) row[lang] = reviewedText(e, row.en) ?? row[lang];
  }
}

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

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export function electionDayBounds(e: Election) {
  const start = atLocalTime(e.date, '00:00');
  return { start, end: new Date(start.getTime() + 24 * 3600 * 1000) };
}

async function duplicateOf(clientId: string): Promise<TapResult | null> {
  const dup = await prisma.unitStatus.findUnique({ where: { clientId } });
  return dup && { id: dup.id, duplicate: true, syncedLate: dup.syncedLate, appliedToUnit: false, timestamp: dup.timestamp };
}

export async function recordTap(
  reporter: Pick<FieldReporter, 'id' | 'unitId' | 'verified'>,
  input: TapInput,
  now = new Date(),
): Promise<TapResult> {
  if (!reporter.verified) throw badRequest('Reporter is not verified yet');

  if (input.clientId) {
    const dup = await duplicateOf(input.clientId);
    if (dup) return dup;
  }

  let ts = input.clientTimestamp ? new Date(input.clientTimestamp) : now;
  if (Number.isNaN(ts.getTime())) throw badRequest('Invalid clientTimestamp');
  if (ts.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw badRequest('clientTimestamp is in the future');
  if (ts > now) ts = now;
  const ageMs = now.getTime() - ts.getTime();
  if (ageMs > env.LATE_SYNC_MAX_HOURS * 3600 * 1000) {
    throw badRequest(`Submissions older than ${env.LATE_SYNC_MAX_HOURS} hours are not accepted`);
  }

  const election = await activeElection();
  if (!election) throw badRequest('No active election');
  const day = electionDayBounds(election);
  if (ts < day.start || ts >= day.end) throw badRequest('Status taps are only accepted on election day');

  const syncedLate = ageMs > LATE_THRESHOLD_MS;
  const unit = await prisma.pollingUnit.findUniqueOrThrow({ where: { id: reporter.unitId } });

  // Geotag = the polling unit's own coordinates, never the reporter's GPS track (§12).
  let row;
  try {
    row = await prisma.unitStatus.create({
      data: {
        unitId: unit.id,
        reporterId: reporter.id,
        electionId: election.id,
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
  } catch (e) {
    // a concurrent replay of the same clientId won the insert
    if (input.clientId && isUniqueViolation(e)) return (await duplicateOf(input.clientId))!;
    throw e;
  }

  const key = { unitId_electionId: { unitId: unit.id, electionId: election.id } };
  const before = await prisma.unitElectionState.upsert({ where: key, create: { unitId: unit.id, electionId: election.id }, update: {} });

  // Conditional updates make "newest submission wins" atomic under concurrent taps.
  const applied = await prisma.unitElectionState.updateMany({
    where: { id: before.id, OR: [{ statusUpdatedAt: null }, { statusUpdatedAt: { lte: ts } }] },
    data: { currentStatus: input.status, statusUpdatedAt: ts },
  });
  if (input.status === 'voting_started') {
    await prisma.unitElectionState.updateMany({
      where: { id: before.id, OR: [{ votingStartedAt: null }, { votingStartedAt: { gt: ts } }] },
      data: { votingStartedAt: ts },
    });
  }
  if (input.status === 'problem') {
    await prisma.unitElectionState.updateMany({
      where: { id: before.id, OR: [{ lastProblemAt: null }, { lastProblemAt: { lt: ts } }] },
      data: { lastProblemAt: ts },
    });
    // "Problem dey" triggers an escalation review by observers (§5 Feature 3.1)
    await enqueueProblem(unit.id, election.id, ts.toISOString());
  }

  await refreshStatusCache(unit.id, election.id);
  // public pages for this ward (unit status, ward detail) show the tap at once
  invalidateMicroCache(unit.inecPuCode.slice(0, 8));
  if (applied.count > 0 && before.currentStatus !== input.status) {
    await enqueueStatusChanged(unit.id, input.status, ts.toISOString());
  }
  return { id: row.id, duplicate: false, syncedLate, appliedToUnit: applied.count > 0, timestamp: ts };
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

type CachedStatus = Omit<UnitStatusView, 'stale' | 'label'>;
const cacheKey = (electionId: string, code: string) => `unit:status:${electionId}:${code}`;

async function refreshStatusCache(unitId: string, electionId: string) {
  const u = await prisma.pollingUnit.findUniqueOrThrow({
    where: { id: unitId },
    include: { states: { where: { electionId } } },
  });
  const s = u.states[0];
  const v: CachedStatus = {
    inecPuCode: u.inecPuCode,
    name: u.name,
    status: s?.currentStatus ?? 'unknown',
    lastConfirmedAt: s?.statusUpdatedAt?.toISOString() ?? null,
    votingStartedAt: s?.votingStartedAt?.toISOString() ?? null,
  };
  await redis.set(cacheKey(electionId, u.inecPuCode), JSON.stringify(v), 'EX', 2 * 86400);
  return v;
}

function toView(raw: CachedStatus, now: Date, lang: Language): UnitStatusView {
  const last = raw.lastConfirmedAt ? new Date(raw.lastConfirmedAt) : null;
  const stale = !last || now.getTime() - last.getTime() > env.STALE_STATUS_MINUTES * 60000;
  return { ...raw, label: STATUS_LABELS[raw.status][lang], stale };
}

/** Sub-100ms path for USSD: Redis first, Postgres on miss. Scoped to the active election. */
export async function getUnitStatus(inecPuCode: string, now = new Date(), lang: Language = 'pcm'): Promise<UnitStatusView | null> {
  const election = await activeElection();
  if (election) {
    const cached = await redis.get(cacheKey(election.id, inecPuCode));
    if (cached) return toView(JSON.parse(cached), now, lang);
  }
  const u = await prisma.pollingUnit.findUnique({ where: { inecPuCode } });
  if (!u) return null;
  if (!election) return toView({ inecPuCode, name: u.name, status: 'unknown', lastConfirmedAt: null, votingStartedAt: null }, now, lang);
  return toView(await refreshStatusCache(u.id, election.id), now, lang);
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

export interface BuddyTarget {
  buddyId: string;
  riderName: string | null;
}

/** Buddies whose (active) Rider votes at each unit, in one query. */
export async function buddiesForUnits(unitIds: string[]): Promise<Map<string, BuddyTarget[]>> {
  const out = new Map<string, BuddyTarget[]>();
  if (!unitIds.length) return out;
  const riders = await prisma.rider.findMany({
    where: { unitId: { in: unitIds }, dissolvedAt: null, buddyId: { not: null }, buddy: { active: true } },
    select: { unitId: true, buddyId: true, name: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const r of riders) {
    const list = out.get(r.unitId!) ?? [];
    if (!list.some((t) => t.buddyId === r.buddyId)) list.push({ buddyId: r.buddyId!, riderName: r.name });
    out.set(r.unitId!, list);
  }
  return out;
}

export async function buddiesForUnit(unitId: string) {
  return (await buddiesForUnits([unitId])).get(unitId) ?? [];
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
