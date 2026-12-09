import { Router } from 'express';
import { z } from 'zod';
import { principalOf, requireKind, signToken } from '../lib/auth.js';
import { hashPhone } from '../lib/crypto.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { body } from '../lib/validate.js';
import { addRider, dissolveRider, ownedRider, registerBuddy, resolveWardAndUnit, setPvcStatus, updateChecklistItem, assistFields } from '../services/buddy.js';
import { activeElection } from '../services/elections.js';
import { getUnitRisk, recommendedArrival } from '../services/risk.js';
import { getUnitStatus } from '../services/tracker.js';
import { ASSIST_CHECKLIST_ITEM, CHECKLIST_ITEMS } from '../services/templates.js';

const CHECKLIST_ORDER: string[] = [...CHECKLIST_ITEMS, ASSIST_CHECKLIST_ITEM].map((i) => i.key);
const checklistRank = (key: string) => (CHECKLIST_ORDER.indexOf(key) + 1 || 99);
import { publicBuddy } from './auth.js';

export const buddyRouter = Router();

const lang = z.enum(['en', 'pcm', 'ha', 'yo', 'ig']);
const availability = z.enum(['morning', 'afternoon', 'evening', 'anytime']);

/** Register as a Buddy. Requires the "phone" token from /auth/otp/verify (proves phone ownership). */
buddyRouter.post('/', requireKind('phone'), async (req, res) => {
  const p = principalOf(req, 'phone');
  const input = body(
    req,
    z.object({
      phone: z.string(),
      name: z.string().trim().min(1).max(80),
      wardCode: z.string(),
      unitCode: z.string().optional(),
      languagePref: lang.default('en'),
      literacyLevel: z.enum(['standard', 'simplified']).default('standard'),
      availability: availability.default('anytime'),
      pvcConfirmed: z.boolean().default(false),
      consent: z.literal(true, { errorMap: () => ({ message: 'You must accept the data processing notice' }) }),
    }),
  );
  // the phone in the body must be the one the OTP was verified for
  let ph: string;
  try {
    ph = hashPhone(input.phone);
  } catch {
    throw badRequest('Invalid phone number');
  }
  if (ph !== p.phoneHash) throw forbidden('Phone does not match the verified number');

  const buddy = await registerBuddy({
    phone: input.phone,
    phoneHash: ph,
    name: input.name,
    inecWardCode: input.wardCode,
    inecPuCode: input.unitCode,
    languagePref: input.languagePref,
    literacyLevel: input.literacyLevel,
    availability: input.availability,
    pvcConfirmed: input.pvcConfirmed,
    consent: true,
  });
  const token = signToken({ kind: 'buddy', id: buddy.id, phoneHash: ph });
  res.status(201).json({ token, buddy: publicBuddy(buddy) });
});

buddyRouter.use('/me', requireKind('buddy'));

buddyRouter.get('/me', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const b = await prisma.buddy.findUniqueOrThrow({ where: { id }, include: { ward: true, unit: true } });
  res.json(publicBuddy(b));
});

buddyRouter.patch('/me', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const input = body(
    req,
    z.object({
      name: z.string().trim().min(1).max(80).optional(),
      unitCode: z.string().nullable().optional(),
      languagePref: lang.optional(),
      literacyLevel: z.enum(['standard', 'simplified']).optional(),
      availability: availability.optional(),
      pvcConfirmed: z.boolean().optional(),
    }),
  );
  const current = await prisma.buddy.findUniqueOrThrow({ where: { id }, include: { ward: true } });
  let unitId: string | null | undefined;
  if (input.unitCode !== undefined) {
    unitId = input.unitCode === null ? null : (await resolveWardAndUnit(current.ward.inecWardCode, input.unitCode)).unitId;
  }
  const { unitCode: _u, ...rest } = input;
  const b = await prisma.buddy.update({ where: { id }, data: { ...rest, ...(unitId !== undefined ? { unitId } : {}) }, include: { ward: true, unit: true } });
  res.json(publicBuddy(b));
});

/** Leave Waka Go: dissolves all pairs and deletes the Buddy's personal data. */
buddyRouter.delete('/me', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const riders = await prisma.rider.findMany({ where: { buddyId: id, dissolvedAt: null } });
  for (const r of riders) await dissolveRider(id, r.id);
  await prisma.buddy.delete({ where: { id } });
  res.status(204).end();
});

// ---- Riders -----------------------------------------------------------------
const riderView = async (riderId: string) => {
  const r = await prisma.rider.findUniqueOrThrow({
    where: { id: riderId },
    include: { unit: true, checklist: { orderBy: { createdAt: 'asc' } }, assists: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  return {
    id: r.id,
    name: r.name,
    pvcStatus: r.pvcStatus,
    assistNeeded: r.assistNeeded,
    assistType: r.assistType,
    availability: r.availability,
    /** give this to the Rider: they can end the pairing via USSD option 7 or a coordinator */
    releaseCode: r.releaseCode,
    unit: r.unit ? { code: r.unit.inecPuCode, name: r.unit.name, relocated: r.unit.relocated, relocationNotice: r.unit.relocationNotice } : null,
    checklist: [...r.checklist].sort((a, b) => checklistRank(a.key) - checklistRank(b.key) || a.createdAt.getTime() - b.createdAt.getTime()).map((c) => ({ id: c.id, key: c.key, label: c.label, status: c.status, dueAt: c.dueAt, completedAt: c.completedAt })),
    assist: r.assists[0] ? { status: r.assists[0].status, type: r.assists[0].type } : null,
  };
};

buddyRouter.get('/me/riders', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const riders = await prisma.rider.findMany({ where: { buddyId: id, dissolvedAt: null }, select: { id: true } });
  res.json(await Promise.all(riders.map((r) => riderView(r.id))));
});

const riderInput = z.object({
  name: z.string().trim().max(60).nullable().optional(),
  unitCode: z.string().optional(),
  pvcStatus: z.enum(['unknown', 'confirmed', 'uncollected']).default('unknown'),
  assistNeeded: z.boolean().default(false),
  assistType: z.enum(['none', 'audio', 'nsl', 'physical']).default('none'),
  /** the Rider agreed that their assistance need may be recorded */
  assistConsent: z.boolean().optional(),
  availability: availability.default('anytime'),
});

buddyRouter.post('/me/riders', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const i = body(req, riderInput);
  const r = await addRider(id, { ...i, inecPuCode: i.unitCode });
  res.status(201).json(await riderView(r.id));
});

buddyRouter.patch('/me/riders/:riderId', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const riderId = String(req.params.riderId);
  const i = body(req, riderInput.partial());
  const rider = await ownedRider(id, riderId);
  if (i.pvcStatus) await setPvcStatus(id, riderId, i.pvcStatus);
  const data: Record<string, unknown> = {};
  if (i.name !== undefined) data.name = i.name;
  if (i.availability) data.availability = i.availability;
  if (i.assistNeeded !== undefined || i.assistType) {
    Object.assign(data, assistFields({ assistNeeded: i.assistNeeded ?? (i.assistType ? i.assistType !== 'none' : rider.assistNeeded), assistType: i.assistType ?? rider.assistType, assistConsent: i.assistConsent ?? (rider.assistConsentAt != null && !i.assistType) }));
  }
  if (i.unitCode) {
    const ward = await prisma.ward.findUniqueOrThrow({ where: { id: rider.wardId } });
    data.unitId = (await resolveWardAndUnit(ward.inecWardCode, i.unitCode)).unitId;
    await prisma.checklistItem.updateMany({ where: { riderId, key: 'polling_unit' }, data: { status: 'done', completedAt: new Date() } });
  }
  if (Object.keys(data).length) await prisma.rider.update({ where: { id: riderId }, data });
  res.json(await riderView(riderId));
});

buddyRouter.delete('/me/riders/:riderId', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  await dissolveRider(id, String(req.params.riderId));
  res.status(204).end();
});

buddyRouter.post('/me/checklist/:itemId', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const { action, note } = body(req, z.object({ action: z.enum(['done', 'escalate']), note: z.string().max(280).optional() }));
  const item = await updateChecklistItem(id, String(req.params.itemId), action, note);
  res.json({ id: item.id, status: item.status });
});

/** Phase 2+3 view for the Buddy: risk briefing + live status for each Rider's unit. */
buddyRouter.get('/me/briefing', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const election = await activeElection();
  const riders = await prisma.rider.findMany({
    where: { buddyId: id, dissolvedAt: null, unitId: { not: null } },
    include: { unit: { include: { ward: true } } },
  });
  const out = [];
  for (const r of riders) {
    const risk = await getUnitRisk(r.unitId!);
    out.push({
      riderId: r.id,
      riderName: r.name,
      unit: { code: r.unit!.inecPuCode, name: r.unit!.name, address: r.unit!.address },
      risk: risk && { score: risk.score, band: risk.band, explanation: risk.explanation, topReasons: risk.top.map((f) => f.reason) },
      recommendedArrival: risk && election ? recommendedArrival(election, risk.score) : null,
      inecOfficePhone: r.unit!.ward.inecOfficePhone,
      bring: ['PVC', ...(r.assistType === 'physical' ? ['walking aid'] : []), ...(r.assistType === 'audio' ? ['earphones'] : [])],
      status: await getUnitStatus(r.unit!.inecPuCode),
    });
  }
  res.json({ election: election && { id: election.id, name: election.name, date: election.date }, riders: out });
});

buddyRouter.get('/me/nudges', async (req, res) => {
  const { id } = principalOf(req, 'buddy');
  const nudges = await prisma.nudge.findMany({
    where: { buddyId: id },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, trigger: true, content: true, channel: true, state: true, createdAt: true, deliveredAt: true, readAt: true },
  });
  res.json(nudges);
});
