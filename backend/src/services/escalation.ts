/**
 * Auto-escalation (Build Doc §5 Feature 3.3), "Problem dey" escalation review,
 * and the "your PU never start" stalled-unit nudges.
 *
 * Only COVERED units (at least one verified field reporter) can escalate: for
 * a unit nobody reports from, "no voting-started tap" carries no information.
 *
 * Claiming and notifying are separate. The claim (unique electionId+dedupKey)
 * guarantees one alert per unit; notification is retried every minute until
 * every recipient is reached or ESCALATION_MAX_ATTEMPTS is hit, so a provider
 * outage or a worker crash between the two never loses an alert.
 */
import { Prisma, type Election, type EscalationLog, type ObserverContact } from '@prisma/client';
import { env } from '../config/env.js';
import { decrypt } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { captureMessage } from '../lib/sentry.js';
import { formatLocalTime } from '../lib/time.js';
import { sendEmail } from '../providers/email.js';
import { sendSms } from '../providers/sms.js';
import { enqueueNudge } from '../queues/index.js';
import { escalationThresholdAt, isElectionDay, pollOpenAt } from './elections.js';
import { STATUS_LABELS, buddiesForUnits } from './tracker.js';

export interface EscalationRecipient {
  contactId: string;
  organisation: string;
  kind: string;
  channel: 'sms' | 'email';
  ok: boolean;
  error?: string;
  at: string;
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Units with at least one verified reporter. */
const covered = { reporters: { some: { verified: true } } } satisfies Prisma.PollingUnitWhereInput;

async function alertText(log: EscalationLog) {
  const unit = await prisma.pollingUnit.findUniqueOrThrow({
    where: { id: log.unitId },
    include: { ward: true, states: { where: { electionId: log.electionId } } },
  });
  const s = unit.states[0];
  const last = s?.statusUpdatedAt ? `${STATUS_LABELS[s.currentStatus].en} at ${formatLocalTime(s.statusUpdatedAt)}` : 'no status reported';
  const where = `PU ${unit.inecPuCode} (${unit.name}), ${unit.ward.name}, ${unit.ward.lga}`;
  const text =
    log.kind === 'problem'
      ? `Waka Go alert ${formatLocalTime(log.thresholdTime)}: a field reporter flagged a PROBLEM at ${where}. Please review. Informational only.`
      : `Waka Go alert ${formatLocalTime(log.triggeredAt)}: no "voting started" confirmation for ${where}. Last: ${last}. Informational only.`;
  const subject = log.kind === 'problem' ? `Waka Go: problem reported at PU ${unit.inecPuCode}` : `Waka Go: PU ${unit.inecPuCode} has not started`;
  return { text, subject, wardId: unit.wardId };
}

/** Send to every recipient not yet reached. Idempotent per contact+channel. */
export async function notifyLog(logId: string): Promise<EscalationLog> {
  const log = await prisma.escalationLog.findUniqueOrThrow({ where: { id: logId } });
  if (log.notifiedAt) return log;
  const { text, subject, wardId } = await alertText(log);
  const contacts = await prisma.observerContact.findMany({ where: { active: true, OR: [{ wardId }, { wardId: null }] } });
  const prev = (log.recipients as unknown as EscalationRecipient[]) ?? [];
  const done = new Set(prev.filter((r) => r.ok).map((r) => `${r.contactId}:${r.channel}`));
  const results: EscalationRecipient[] = [...prev.filter((r) => r.ok)];

  const send = async (c: ObserverContact, channel: 'sms' | 'email') => {
    if (done.has(`${c.id}:${channel}`)) return;
    const r = channel === 'sms' ? await sendSms(decrypt(c.phoneEnc!), text) : await sendEmail(c.email!, subject, text);
    results.push({ contactId: c.id, organisation: c.organisation, kind: c.kind, channel, ok: r.ok, error: r.error, at: new Date().toISOString() });
  };
  for (const c of contacts) {
    if (c.phoneEnc) await send(c, 'sms');
    if (c.email) await send(c, 'email');
  }

  const failed = results.filter((r) => !r.ok);
  const attempts = log.attempts + 1;
  const updated = await prisma.escalationLog.update({
    where: { id: log.id },
    data: {
      recipients: results as unknown as Prisma.InputJsonValue,
      attempts,
      notifiedAt: failed.length === 0 ? new Date() : null,
      lastError: failed.length ? failed.map((f) => `${f.organisation}/${f.channel}: ${f.error}`).join('; ') : null,
    },
  });
  if (failed.length && attempts >= env.ESCALATION_MAX_ATTEMPTS) {
    const msg = `Escalation ${log.id} could not reach ${failed.length} recipient(s) after ${attempts} attempts`;
    logger.error({ logId: log.id, lastError: updated.lastError }, msg);
    captureMessage(msg, { logId: log.id });
  }
  if (contacts.length === 0) logger.warn({ wardId }, 'escalation has no observer contacts configured');
  return updated;
}

/** Retry every escalation of this election that has not reached all recipients. */
export async function processPendingEscalations(election: Election) {
  const pending = await prisma.escalationLog.findMany({
    where: { electionId: election.id, notifiedAt: null, attempts: { lt: env.ESCALATION_MAX_ATTEMPTS } },
    select: { id: true },
  });
  for (const p of pending) {
    try {
      await notifyLog(p.id);
    } catch (e) {
      logger.error({ logId: p.id, err: (e as Error).message }, 'escalation notify failed');
    }
  }
  return pending.length;
}

/**
 * Runs every minute. On election day, claims every covered unit past its
 * (zone-specific) threshold with no "voting started" tap, tells its Buddies,
 * then (re)sends any alert not yet delivered.
 */
export async function runEscalationCheck(election: Election, now = new Date()) {
  const created: EscalationLog[] = [];
  if (isElectionDay(election, now)) {
    const units = await prisma.pollingUnit.findMany({
      where: {
        ...covered,
        states: { none: { electionId: election.id, votingStartedAt: { not: null } } },
        escalations: { none: { electionId: election.id, kind: 'no_start' } },
      },
      include: { ward: true, states: { where: { electionId: election.id } } },
    });
    for (const unit of units) {
      const threshold = escalationThresholdAt(election, unit.ward.state);
      if (now < threshold) continue;
      try {
        created.push(
          await prisma.escalationLog.create({
            data: {
              unitId: unit.id,
              electionId: election.id,
              kind: 'no_start',
              dedupKey: `no_start:${unit.id}`,
              thresholdTime: threshold,
              triggeredAt: now,
              lastStatus: unit.states[0]?.currentStatus ?? 'unknown',
              recipients: [],
            },
          }),
        );
      } catch (e) {
        if (!isUniqueViolation(e)) throw e; // another worker claimed it
      }
    }

    const targets = await buddiesForUnits(created.map((l) => l.unitId));
    const names = new Map(units.map((u) => [u.id, u.name]));
    for (const log of created) {
      for (const t of targets.get(log.unitId) ?? []) {
        await enqueueNudge({
          buddyId: t.buddyId,
          unitId: log.unitId,
          trigger: 'escalation',
          templateKey: 'escalation',
          facts: { riderName: t.riderName, unitName: names.get(log.unitId), time: formatLocalTime(now), stalled: true },
          dedupKey: `esc:${t.buddyId}:${log.unitId}:${election.id}`,
          dedupTtlSeconds: 24 * 3600,
        });
      }
    }
    if (created.length) logger.info({ count: created.length }, 'escalations triggered');
  }
  await processPendingEscalations(election);
  return created;
}

/** "Problem dey": one observer review alert per unit per hour. */
export async function escalateProblem(unitId: string, electionId: string, at: Date) {
  const hour = at.toISOString().slice(0, 13);
  let log: EscalationLog;
  try {
    log = await prisma.escalationLog.create({
      data: { unitId, electionId, kind: 'problem', dedupKey: `problem:${unitId}:${hour}`, thresholdTime: at, triggeredAt: new Date(), lastStatus: 'problem', recipients: [] },
    });
  } catch (e) {
    if (isUniqueViolation(e)) return null;
    throw e;
  }
  return notifyLog(log.id);
}

/**
 * Every 15 minutes from poll-open + 45 min: Buddies of covered units that have
 * not started get a "hold on, we know" nudge, at most once per hour per unit.
 */
export async function runStalledCheck(election: Election, now = new Date()) {
  if (!isElectionDay(election, now)) return 0;
  const open = pollOpenAt(election);
  if (now.getTime() < open.getTime() + 45 * 60000) return 0;
  if (now.getTime() > open.getTime() + 8 * 3600000) return 0;

  const riders = await prisma.rider.findMany({
    where: {
      dissolvedAt: null,
      buddyId: { not: null },
      buddy: { active: true },
      unit: { ...covered, states: { none: { electionId: election.id, votingStartedAt: { not: null } } } },
    },
    select: { buddyId: true, name: true, unitId: true, unit: { select: { name: true } } },
  });
  const nextHour = new Date(Math.ceil((now.getTime() + 60 * 60000) / 3600000) * 3600000);
  const hourBucket = Math.floor(now.getTime() / 3600000);
  const seen = new Set<string>();
  for (const r of riders) {
    const k = `${r.buddyId}:${r.unitId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    await enqueueNudge({
      buddyId: r.buddyId!,
      unitId: r.unitId,
      trigger: 'status_update',
      templateKey: 'stalled',
      facts: { riderName: r.name, unitName: r.unit!.name, time: formatLocalTime(nextHour), stalled: true },
      dedupKey: `stalled:${k}:${hourBucket}`,
      dedupTtlSeconds: 3600,
    });
  }
  return seen.size;
}

export async function acknowledgeEscalation(id: string, by: string) {
  return prisma.escalationLog.update({ where: { id }, data: { acknowledged: true, acknowledgedBy: by, acknowledgedAt: new Date() } });
}
