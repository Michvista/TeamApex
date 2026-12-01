/**
 * Auto-escalation (Build Doc §5 Feature 3.3) and the "your PU never start"
 * stalled-unit nudges that keep voters from going home.
 */
import type { Election, ObserverContact } from '@prisma/client';
import { decrypt } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { formatLocalTime } from '../lib/time.js';
import { sendSms } from '../providers/sms.js';
import { enqueueNudge } from '../queues/index.js';
import { escalationThresholdAt, isElectionDay, pollOpenAt } from './elections.js';
import { STATUS_LABELS, buddiesForUnit } from './tracker.js';

export interface EscalationRecipient {
  contactId: string;
  organisation: string;
  kind: string;
  channel: 'sms' | 'email';
  ok: boolean;
  error?: string;
}

async function notifyContact(c: ObserverContact, text: string): Promise<EscalationRecipient[]> {
  const out: EscalationRecipient[] = [];
  if (c.phoneEnc) {
    const r = await sendSms(decrypt(c.phoneEnc), text);
    out.push({ contactId: c.id, organisation: c.organisation, kind: c.kind, channel: 'sms', ok: r.ok, error: r.error });
  }
  if (c.email) {
    // Email transport is not wired yet; logged so the dashboard alert feed still shows it.
    logger.info({ contactId: c.id }, '[email:mock] escalation alert');
    out.push({ contactId: c.id, organisation: c.organisation, kind: c.kind, channel: 'email', ok: true });
  }
  return out;
}

/**
 * Runs every minute on election day. For each unit past its (zone-specific)
 * threshold with no "voting started" tap and no prior escalation: alert INEC
 * and CSO observer contacts, log publicly, and tell the unit's Buddies.
 * Informational only: it reports an ABSENCE of a "started" confirmation.
 */
export async function runEscalationCheck(election: Election, now = new Date()) {
  if (!isElectionDay(election, now)) return [];
  const units = await prisma.pollingUnit.findMany({
    where: { votingStartedAt: null, escalations: { none: { electionId: election.id } } },
    include: { ward: true },
  });
  const created = [];
  for (const unit of units) {
    const threshold = escalationThresholdAt(election, unit.ward.state);
    if (now < threshold) continue;

    // claim first (unique unitId+electionId) so concurrent workers never double-alert
    let log;
    try {
      log = await prisma.escalationLog.create({
        data: { unitId: unit.id, electionId: election.id, thresholdTime: threshold, triggeredAt: now, lastStatus: unit.currentStatus, recipients: [] },
      });
    } catch {
      continue;
    }

    const contacts = await prisma.observerContact.findMany({
      where: { active: true, OR: [{ wardId: unit.wardId }, { wardId: null }] },
    });
    const last = unit.statusUpdatedAt
      ? `${STATUS_LABELS[unit.currentStatus].en} at ${formatLocalTime(unit.statusUpdatedAt)}`
      : 'no status reported';
    const text =
      `Waka Go alert ${formatLocalTime(now)}: no "voting started" confirmation for PU ${unit.inecPuCode} ` +
      `(${unit.name}), ${unit.ward.name}, ${unit.ward.lga}. Last: ${last}. Informational only.`;
    const recipients = (await Promise.all(contacts.map((c) => notifyContact(c, text)))).flat();
    await prisma.escalationLog.update({ where: { id: log.id }, data: { recipients: recipients as object[] } });

    for (const t of await buddiesForUnit(unit.id)) {
      await enqueueNudge({
        buddyId: t.buddyId,
        unitId: unit.id,
        trigger: 'escalation',
        templateKey: 'escalation',
        facts: { riderName: t.riderName, unitName: unit.name, time: formatLocalTime(now), stalled: true },
        dedupKey: `esc:${t.buddyId}:${unit.id}:${election.id}`,
        dedupTtlSeconds: 24 * 3600,
      });
    }
    created.push(log);
  }
  if (created.length) logger.info({ count: created.length }, 'escalations triggered');
  return created;
}

/**
 * Every 15 minutes from poll-open + 45 min: Buddies of units that have not
 * started get a "hold on, we know" nudge, at most once per hour per unit.
 */
export async function runStalledCheck(election: Election, now = new Date()) {
  if (!isElectionDay(election, now)) return 0;
  const open = pollOpenAt(election);
  if (now.getTime() < open.getTime() + 45 * 60000) return 0;
  if (now.getTime() > open.getTime() + 8 * 3600000) return 0;

  const units = await prisma.pollingUnit.findMany({ where: { votingStartedAt: null } });
  const nextHour = new Date(Math.ceil((now.getTime() + 60 * 60000) / 3600000) * 3600000);
  const hourBucket = Math.floor(now.getTime() / 3600000);
  let sent = 0;
  for (const unit of units) {
    for (const t of await buddiesForUnit(unit.id)) {
      await enqueueNudge({
        buddyId: t.buddyId,
        unitId: unit.id,
        trigger: 'status_update',
        templateKey: 'stalled',
        facts: { riderName: t.riderName, unitName: unit.name, time: formatLocalTime(nextHour), stalled: true },
        dedupKey: `stalled:${t.buddyId}:${unit.id}:${hourBucket}`,
        dedupTtlSeconds: 3600,
      });
      sent++;
    }
  }
  return sent;
}

export async function acknowledgeEscalation(id: string, by: string) {
  return prisma.escalationLog.update({ where: { id }, data: { acknowledged: true, acknowledgedBy: by, acknowledgedAt: new Date() } });
}
