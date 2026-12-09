/**
 * Buddy Service: registration, Riders, checklist, matching, PVC updates,
 * dissolution and assist escalation (Build Doc §3 Feature 1.2, §6).
 */
import type { Availability, Buddy, PvcStatus, Prisma, Rider } from '@prisma/client';
import { env } from '../config/env.js';
import { conflict, forbidden, notFound, badRequest } from '../lib/errors.js';
import crypto from 'node:crypto';
import { decrypt, encryptPhone } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { sendSms } from '../providers/sms.js';
import { prisma } from '../lib/prisma.js';
import { enqueueAssistNotice, enqueueMatch, enqueueNudge } from '../queues/index.js';
import { ASSIST_CHECKLIST_ITEM, CHECKLIST_ITEMS } from './templates.js';
import { activeElection } from './elections.js';
import { recomputeWardReadiness } from './wards.js';

export interface RegisterBuddyInput {
  phone: string;
  phoneHash: string;
  name: string;
  inecWardCode: string;
  inecPuCode?: string;
  languagePref: Buddy['languagePref'];
  literacyLevel: Buddy['literacyLevel'];
  availability: Availability;
  pvcConfirmed: boolean;
  consent: true;
}

export async function resolveWardAndUnit(inecWardCode: string, inecPuCode?: string) {
  const ward = await prisma.ward.findUnique({ where: { inecWardCode } });
  if (!ward) throw badRequest(`Unknown ward code ${inecWardCode}`);
  let unitId: string | null = null;
  if (inecPuCode) {
    const unit = await prisma.pollingUnit.findUnique({ where: { inecPuCode } });
    if (!unit) throw badRequest(`Unknown polling unit code ${inecPuCode}`);
    if (unit.wardId !== ward.id) throw badRequest('Polling unit is not in that ward');
    unitId = unit.id;
  }
  return { ward, unitId };
}

export async function registerBuddy(i: RegisterBuddyInput) {
  const existing = await prisma.buddy.findUnique({ where: { phoneHash: i.phoneHash } });
  if (existing) throw conflict('This phone is already registered as a Buddy');
  const { ward, unitId } = await resolveWardAndUnit(i.inecWardCode, i.inecPuCode);
  const buddy = await prisma.buddy.create({
    data: {
      phoneHash: i.phoneHash,
      phoneEnc: encryptPhone(i.phone),
      name: i.name,
      wardId: ward.id,
      unitId,
      languagePref: i.languagePref,
      literacyLevel: i.literacyLevel,
      availability: i.availability,
      pvcConfirmed: i.pvcConfirmed,
      consentAt: new Date(),
    },
  });
  // onboarding: explain what a Buddy and a Rider are and what messages to expect
  await enqueueNudge({ buddyId: buddy.id, trigger: 'welcome', templateKey: 'welcome', facts: {}, dedupKey: `welcome:${buddy.id}`, dedupTtlSeconds: 30 * 24 * 3600 });
  // a new Buddy in the ward may be the match a waiting Rider needs
  const waiting = await prisma.rider.findMany({ where: { wardId: ward.id, awaitingMatch: true, dissolvedAt: null }, select: { id: true } });
  for (const r of waiting) await enqueueMatch(r.id);
  return buddy;
}

/** Unambiguous characters only (no 0/O, 1/I/L) so it can be read out over the phone. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newReleaseCode(): string {
  let c = '';
  for (let i = 0; i < 6; i++) c += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  return c;
}

/** Locks the Buddy row for the rest of the transaction, so Rider-cap checks are atomic. */
async function lockBuddy(tx: Prisma.TransactionClient, buddyId: string) {
  await tx.$queryRaw`SELECT id FROM "Buddy" WHERE id = ${buddyId} FOR UPDATE`;
  return tx.rider.count({ where: { buddyId, dissolvedAt: null } });
}

export async function checklistFor(rider: Pick<Rider, 'id' | 'assistNeeded'>, tx: Prisma.TransactionClient = prisma) {
  const election = await activeElection();
  const items: { key: string; label: string }[] = [...CHECKLIST_ITEMS];
  if (rider.assistNeeded) items.push(ASSIST_CHECKLIST_ITEM);
  await tx.checklistItem.createMany({
    data: items.map((it) => ({
      riderId: rider.id,
      key: it.key,
      label: it.label,
      dueAt: it.key === 'collection_deadline' || it.key === 'pvc_status' ? election?.pvcCollectionDeadline ?? null : null,
    })),
    skipDuplicates: true,
  });
}

export interface AddRiderInput {
  name?: string | null;
  inecPuCode?: string;
  pvcStatus: PvcStatus;
  assistNeeded: boolean;
  assistType: Rider['assistType'];
  /** The Rider agreed that their assistance need may be recorded. Required whenever one is given. */
  assistConsent?: boolean;
  availability: Availability;
}

/**
 * An assistance need (walking help, audio, sign language) is disability-related data, so it is only
 * stored when the Rider agreed to it. Returns the fields to write.
 */
export function assistFields(i: { assistNeeded?: boolean; assistType?: Rider['assistType']; assistConsent?: boolean }) {
  const needed = !!i.assistNeeded && !!i.assistType && i.assistType !== 'none';
  if (needed && i.assistConsent !== true) throw badRequest('Ask your Rider first: an assistance need is only recorded if they agree (assistConsent: true)');
  return needed
    ? { assistNeeded: true, assistType: i.assistType!, assistConsentAt: new Date() }
    : { assistNeeded: false, assistType: 'none' as const, assistConsentAt: null };
}

export async function addRider(buddyId: string, i: AddRiderInput) {
  const buddy = await prisma.buddy.findUniqueOrThrow({ where: { id: buddyId }, include: { ward: true } });

  // "The system confirms both are in the same ward": a Rider's unit must be in the Buddy's ward.
  const { unitId } = await resolveWardAndUnit(buddy.ward.inecWardCode, i.inecPuCode);

  const rider = await prisma.$transaction(async (tx) => {
    if ((await lockBuddy(tx, buddyId)) >= env.MAX_RIDERS_PER_BUDDY) {
      throw conflict(`A Buddy can bring at most ${env.MAX_RIDERS_PER_BUDDY} Rider(s)`);
    }
    const r = await tx.rider.create({
      data: {
        buddyId,
        releaseCode: newReleaseCode(),
        wardId: buddy.wardId,
        unitId,
        name: i.name ?? null,
        pvcStatus: i.pvcStatus,
        ...assistFields(i),
        availability: i.availability,
      },
    });
    await checklistFor(r, tx);
    if (i.pvcStatus === 'confirmed') {
      await tx.checklistItem.updateMany({ where: { riderId: r.id, key: 'pvc_status' }, data: { status: 'done', completedAt: new Date() } });
    }
    return r;
  });

  if (rider.assistNeeded && rider.assistType === 'physical') await requestAssist(rider.id, 'physical', 'accessibility');

  const first = await prisma.checklistItem.findFirst({ where: { riderId: rider.id, status: 'pending' }, orderBy: { createdAt: 'asc' } });
  if (first) {
    await enqueueNudge({
      buddyId,
      trigger: 'checklist',
      templateKey: 'checklist_intro',
      facts: { riderName: rider.name, item: first.label },
      buttons: checklistButtons(first.id),
    });
  }
  return rider;
}

export const checklistButtons = (itemId: string) => [
  { id: `CHK:${itemId}:done`, title: 'Done' },
  { id: `CHK:${itemId}:escalate`, title: 'Need help' },
];

export async function ownedRider(buddyId: string, riderId: string) {
  const rider = await prisma.rider.findUnique({ where: { id: riderId } });
  if (!rider || rider.dissolvedAt) throw notFound('Rider not found');
  if (rider.buddyId !== buddyId) throw forbidden();
  return rider;
}

/**
 * Update a Rider's PVC status. A move from not-collected to confirmed bumps
 * the ward's aggregate PVC estimate so the Gap Map ticks upward.
 */
export async function setPvcStatus(buddyId: string, riderId: string, status: PvcStatus) {
  const rider = await ownedRider(buddyId, riderId);
  if (rider.pvcStatus === status) return rider;
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.rider.update({ where: { id: riderId }, data: { pvcStatus: status } });
    if (status === 'confirmed') {
      await tx.checklistItem.updateMany({ where: { riderId, key: 'pvc_status' }, data: { status: 'done', completedAt: new Date() } });
      if (rider.pvcStatus === 'uncollected') {
        await tx.ward.update({ where: { id: rider.wardId }, data: { pvcCollectedEst: { increment: 1 } } });
      }
    } else if (rider.pvcStatus === 'confirmed' && status === 'uncollected') {
      await tx.ward.update({ where: { id: rider.wardId }, data: { pvcCollectedEst: { decrement: 1 } } });
    }
    return r;
  });
  await recomputeWardReadiness(rider.wardId);
  return updated;
}

export async function updateChecklistItem(buddyId: string, itemId: string, action: 'done' | 'escalate', note?: string) {
  const item = await prisma.checklistItem.findUnique({ where: { id: itemId }, include: { rider: true } });
  if (!item || item.rider.buddyId !== buddyId || item.rider.dissolvedAt) throw notFound('Checklist item not found');
  if (action === 'done') {
    const updated = await prisma.checklistItem.update({ where: { id: itemId }, data: { status: 'done', completedAt: new Date() } });
    await sendNextChecklistItem(buddyId, item.riderId);
    return updated;
  }
  const updated = await prisma.checklistItem.update({ where: { id: itemId }, data: { status: 'escalated' } });
  await requestAssist(item.riderId, item.rider.assistType === 'none' ? 'physical' : item.rider.assistType, 'checklist_escalation', note ?? item.label);
  return updated;
}

async function sendNextChecklistItem(buddyId: string, riderId: string) {
  const next = await prisma.checklistItem.findFirst({ where: { riderId, status: 'pending' }, orderBy: { createdAt: 'asc' }, include: { rider: true } });
  if (!next) return;
  await enqueueNudge({
    buddyId,
    trigger: 'checklist',
    templateKey: 'checklist_intro',
    facts: { riderName: next.rider.name, item: next.label },
    buttons: checklistButtons(next.id),
    dedupKey: `chk:${next.id}`,
  });
}

/**
 * Escalate to a human: matches a trained volunteer (or the ward coordinator)
 * in the same ward with the fewest open assignments. No automated transport.
 */
export async function requestAssist(riderId: string, type: Rider['assistType'], reason: string, note?: string) {
  const rider = await prisma.rider.findUniqueOrThrow({ where: { id: riderId } });
  const volunteers = await prisma.volunteer.findMany({
    where: {
      wardId: rider.wardId,
      active: true,
      OR: [{ assistTypes: { has: type } }, { isCoordinator: true }],
    },
    include: { _count: { select: { assists: { where: { status: { in: ['open', 'matched'] } } } } } },
  });
  volunteers.sort(
    (a, b) =>
      Number(b.assistTypes.includes(type)) - Number(a.assistTypes.includes(type)) ||
      Number(b.trained) - Number(a.trained) ||
      a._count.assists - b._count.assists,
  );
  const v = volunteers[0];
  const req = await prisma.assistRequest.create({
    data: {
      riderId,
      type,
      reason,
      note,
      volunteerId: v?.id ?? null,
      status: v ? 'matched' : 'open',
      matchedAt: v ? new Date() : null,
    },
  });
  if (v) await enqueueAssistNotice(req.id);
  return req;
}

/**
 * Tell the matched volunteer. The Buddy asked for in-person help, so the
 * volunteer gets the Buddy's name and number to arrange it, never the Rider's.
 */
export async function notifyAssist(assistId: string) {
  const a = await prisma.assistRequest.findUnique({
    where: { id: assistId },
    include: { volunteer: true, rider: { include: { ward: true, unit: true, buddy: true } } },
  });
  if (!a?.volunteer || a.notifiedAt || a.status !== 'matched') return null;
  const buddy = a.rider.buddy;
  const contact = buddy ? `Contact the Buddy ${buddy.name} on ${decrypt(buddy.phoneEnc)}.` : 'The ward coordinator will share contact details.';
  const text = `Waka Go: new ${a.type} assist request in ${a.rider.ward.name}${a.rider.unit ? `, PU ${a.rider.unit.inecPuCode}` : ''}. ${contact}`;
  const res = await sendSms(decrypt(a.volunteer.phoneEnc), text);
  if (!res.ok) throw new Error(`assist notice failed: ${res.error}`); // BullMQ retries
  return prisma.assistRequest.update({ where: { id: a.id }, data: { notifiedAt: new Date() } });
}

/** Either party can dissolve the pair at any time. The Rider record is detached and its name wiped. */
export async function dissolveRider(buddyId: string, riderId: string) {
  await ownedRider(buddyId, riderId);
  return prisma.rider.update({
    where: { id: riderId },
    data: { dissolvedAt: new Date(), buddyId: null, name: null, awaitingMatch: false, releaseCode: null },
  });
}

/**
 * Rider-side exit: anyone holding the Rider's release code (the Rider, or a
 * coordinator acting for them) can end the pairing without the Buddy.
 */
export async function dissolveByReleaseCode(code: string) {
  const rider = await prisma.rider.findUnique({ where: { releaseCode: code.trim().toUpperCase() } });
  if (!rider || rider.dissolvedAt) return null;
  return prisma.rider.update({
    where: { id: rider.id },
    data: { dissolvedAt: new Date(), buddyId: null, name: null, awaitingMatch: false, releaseCode: null },
  });
}

// ---------------------------------------------------------------------------
// Matching for Riders who came in without a Buddy (e.g. via a coordinator).
// Ranking: same polling unit > same ward; schedule compatibility; fewest riders.
// ---------------------------------------------------------------------------
export function availabilityCompatible(a: Availability, b: Availability): boolean {
  return a === 'anytime' || b === 'anytime' || a === b;
}

export function rankBuddies<T extends { unitId: string | null; availability: Availability; riderCount: number; pvcConfirmed: boolean }>(
  rider: { unitId: string | null; availability: Availability },
  candidates: T[],
  maxRiders = env.MAX_RIDERS_PER_BUDDY,
): T[] {
  return candidates
    .filter((c) => c.riderCount < maxRiders)
    .map((c) => ({
      c,
      score:
        (rider.unitId && c.unitId === rider.unitId ? 50 : 0) +
        (availabilityCompatible(rider.availability, c.availability) ? 30 : 0) +
        (c.pvcConfirmed ? 10 : 0) -
        c.riderCount * 5,
    }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}

export async function createUnmatchedRider(input: AddRiderInput & { inecWardCode: string }) {
  const { ward, unitId } = await resolveWardAndUnit(input.inecWardCode, input.inecPuCode);
  const rider = await prisma.rider.create({
    data: {
      wardId: ward.id,
      unitId,
      name: input.name ?? null,
      pvcStatus: input.pvcStatus,
      ...assistFields(input),
      availability: input.availability,
      awaitingMatch: true,
      releaseCode: newReleaseCode(),
    },
  });
  await enqueueMatch(rider.id);
  return rider;
}

export async function matchRider(riderId: string) {
  const rider = await prisma.rider.findUnique({ where: { id: riderId } });
  if (!rider || !rider.awaitingMatch || rider.dissolvedAt) return null;
  const buddies = await prisma.buddy.findMany({
    where: { wardId: rider.wardId, active: true },
    include: { _count: { select: { riders: { where: { dissolvedAt: null } } } } },
  });
  const ranked = rankBuddies(
    rider,
    buddies.map((b) => ({ ...b, riderCount: b._count.riders })),
  );
  // Try candidates in rank order; the cap is re-checked under a row lock.
  let matched: Rider | null = null;
  let buddyId: string | null = null;
  for (const cand of ranked) {
    matched = await prisma.$transaction(async (tx) => {
      if ((await lockBuddy(tx, cand.id)) >= env.MAX_RIDERS_PER_BUDDY) return null;
      const claimed = await tx.rider.updateMany({ where: { id: rider.id, awaitingMatch: true }, data: { buddyId: cand.id, awaitingMatch: false } });
      if (claimed.count === 0) return null;
      const r = await tx.rider.findUniqueOrThrow({ where: { id: rider.id } });
      await checklistFor(r, tx);
      return r;
    });
    if (matched) {
      buddyId = cand.id;
      break;
    }
  }
  if (!matched || !buddyId) return null;
  const best = { id: buddyId };
  const first = await prisma.checklistItem.findFirst({ where: { riderId: matched.id, status: 'pending' }, orderBy: { createdAt: 'asc' } });
  if (first) {
    await enqueueNudge({
      buddyId: best.id,
      trigger: 'checklist',
      templateKey: 'checklist_intro',
      facts: { riderName: matched.name, item: first.label },
      buttons: checklistButtons(first.id),
    });
  }
  return { rider: matched, buddyId: best.id };
}

/** Periodic retry for Riders still waiting for a Buddy. */
export async function rematchWaitingRiders() {
  const waiting = await prisma.rider.findMany({ where: { awaitingMatch: true, dissolvedAt: null }, select: { id: true } });
  let matched = 0;
  for (const r of waiting) if (await matchRider(r.id)) matched++;
  if (waiting.length) logger.info({ waiting: waiting.length, matched }, 'rematch run');
  return { waiting: waiting.length, matched };
}

/** Daily reminder for pending checklist items as the PVC deadline approaches (T-14, T-7, T-3, T-1). */
export async function sendChecklistReminders(now = new Date()) {
  const election = await activeElection();
  if (!election?.pvcCollectionDeadline) return 0;
  const daysLeft = Math.ceil((election.pvcCollectionDeadline.getTime() - now.getTime()) / 86400000);
  if (![14, 7, 3, 1].includes(daysLeft)) return 0;
  const items = await prisma.checklistItem.findMany({
    where: { status: 'pending', rider: { dissolvedAt: null, buddyId: { not: null } } },
    include: { rider: true },
    orderBy: { createdAt: 'asc' },
  });
  const deadline = election.pvcCollectionDeadline.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });
  // one message per Rider, listing every pending step (not one message per item)
  const byRider = new Map<string, typeof items>();
  for (const it of items) byRider.set(it.riderId, [...(byRider.get(it.riderId) ?? []), it]);
  for (const [riderId, list] of byRider) {
    const rider = list[0]!.rider;
    await enqueueNudge({
      buddyId: rider.buddyId!,
      trigger: 'reminder',
      templateKey: 'reminder',
      facts: { riderName: rider.name, item: list.map((i) => i.label).join('; '), deadline },
      // buttons act on the first pending step; the rest follow one by one after "Done"
      buttons: checklistButtons(list[0]!.id),
      dedupKey: `rem:${riderId}:${daysLeft}`,
      dedupTtlSeconds: 2 * 86400,
    });
  }
  return byRider.size;
}
