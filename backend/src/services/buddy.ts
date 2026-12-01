/**
 * Buddy Service: registration, Riders, checklist, matching, PVC updates,
 * dissolution and assist escalation (Build Doc §3 Feature 1.2, §6).
 */
import type { Availability, Buddy, PvcStatus, Prisma, Rider } from '@prisma/client';
import { env } from '../config/env.js';
import { conflict, forbidden, notFound, badRequest } from '../lib/errors.js';
import { encryptPhone } from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';
import { enqueueMatch, enqueueNudge } from '../queues/index.js';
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
  return prisma.buddy.create({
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
  availability: Availability;
}

export async function addRider(buddyId: string, i: AddRiderInput) {
  const buddy = await prisma.buddy.findUniqueOrThrow({ where: { id: buddyId }, include: { ward: true } });
  const activeRiders = await prisma.rider.count({ where: { buddyId, dissolvedAt: null } });
  if (activeRiders >= env.MAX_RIDERS_PER_BUDDY) throw conflict(`A Buddy can bring at most ${env.MAX_RIDERS_PER_BUDDY} Rider(s)`);

  // "The system confirms both are in the same ward": a Rider's unit must be in the Buddy's ward.
  const { unitId } = await resolveWardAndUnit(buddy.ward.inecWardCode, i.inecPuCode);

  const rider = await prisma.$transaction(async (tx) => {
    const r = await tx.rider.create({
      data: {
        buddyId,
        wardId: buddy.wardId,
        unitId,
        name: i.name ?? null,
        pvcStatus: i.pvcStatus,
        assistNeeded: i.assistNeeded,
        assistType: i.assistNeeded ? i.assistType : 'none',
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
  return prisma.assistRequest.create({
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
}

/** Either party can dissolve the pair at any time. The Rider record is detached and its name wiped. */
export async function dissolveRider(buddyId: string, riderId: string) {
  await ownedRider(buddyId, riderId);
  return prisma.rider.update({
    where: { id: riderId },
    data: { dissolvedAt: new Date(), buddyId: null, name: null, awaitingMatch: false },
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
      assistNeeded: input.assistNeeded,
      assistType: input.assistNeeded ? input.assistType : 'none',
      availability: input.availability,
      awaitingMatch: true,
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
  const best = ranked[0];
  if (!best) return null;
  const matched = await prisma.$transaction(async (tx) => {
    const r = await tx.rider.update({ where: { id: rider.id }, data: { buddyId: best.id, awaitingMatch: false } });
    await checklistFor(r, tx);
    return r;
  });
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

/** Daily reminder for pending checklist items as the PVC deadline approaches (T-14, T-7, T-3, T-1). */
export async function sendChecklistReminders(now = new Date()) {
  const election = await activeElection();
  if (!election?.pvcCollectionDeadline) return 0;
  const daysLeft = Math.ceil((election.pvcCollectionDeadline.getTime() - now.getTime()) / 86400000);
  if (![14, 7, 3, 1].includes(daysLeft)) return 0;
  const items = await prisma.checklistItem.findMany({
    where: { status: 'pending', rider: { dissolvedAt: null, buddyId: { not: null } } },
    include: { rider: true },
  });
  const deadline = election.pvcCollectionDeadline.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });
  for (const it of items) {
    await enqueueNudge({
      buddyId: it.rider.buddyId!,
      trigger: 'reminder',
      templateKey: 'reminder',
      facts: { riderName: it.rider.name, item: it.label, deadline },
      buttons: checklistButtons(it.id),
      dedupKey: `rem:${it.id}:${daysLeft}`,
      dedupTtlSeconds: 2 * 86400,
    });
  }
  return items.length;
}
