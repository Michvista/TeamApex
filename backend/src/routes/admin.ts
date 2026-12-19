/**
 * Staff APIs for the observer / INEC / CSO / coordinator dashboard and for
 * loading INEC open data. Role checks: admin can do everything.
 */
import { Router } from 'express';
import { z } from 'zod';
import { forgetStaff, principalOf, requireStaff } from '../lib/auth.js';
import { getLlmHealth } from '../lib/llmHealth.js';
import { encryptPhone, hashPhone, hashPin, randomDigits } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { body, patchOf, query } from '../lib/validate.js';
import { queue } from '../queues/index.js';
import { createUnmatchedRider, dissolveByReleaseCode, rematchWaitingRiders } from '../services/buddy.js';
import { acknowledgeEscalation, runEscalationCheck } from '../services/escalation.js';
import { activateElection, activeElection, requireActiveElection } from '../services/elections.js';
import { computeAllCards } from '../services/reportCard.js';
import { scoreAllUnits, sendRiskBriefings } from '../services/risk.js';
import { puDigits } from '../services/ussd.js';
import { recomputeWardReadiness } from '../services/wards.js';

export const adminRouter = Router();
adminRouter.use(requireStaff());

const lang = z.enum(['en', 'pcm', 'ha', 'yo', 'ig']);
const hhmm = z.string().regex(/^\d{2}:\d{2}$/);
const phoneField = z.string().min(7);

function phoneFields(phone: string) {
  try {
    return { phoneHash: hashPhone(phone), phoneEnc: encryptPhone(phone) };
  } catch {
    throw badRequest('Invalid Nigerian phone number');
  }
}

// ---- Dashboard: pilot success metrics (Build Doc §13) -------------------------------
adminRouter.get('/dashboard', async (_req, res) => {
  const election = await activeElection();
  const eid = election?.id ?? '__none__';
  const [buddies, riders, ridersConfirmed, unitsTotal, unitsCovered, unitsWithTap, nudgesSent, nudgesDelivered, assistMatched, escalations, wards, cards] =
    await Promise.all([
      prisma.buddy.count({ where: { active: true } }),
      prisma.rider.count({ where: { dissolvedAt: null, buddyId: { not: null } } }),
      prisma.rider.count({ where: { dissolvedAt: null, buddyId: { not: null }, pvcStatus: 'confirmed' } }),
      prisma.pollingUnit.count(),
      prisma.pollingUnit.count({ where: { reporters: { some: { verified: true } } } }),
      prisma.unitElectionState.count({ where: { electionId: eid, statusUpdatedAt: { not: null } } }),
      prisma.nudge.count({ where: { state: { in: ['sent', 'delivered', 'read', 'fell_back', 'failed'] } } }),
      prisma.nudge.count({ where: { state: { in: ['delivered', 'read'] } } }),
      prisma.assistRequest.count({ where: { status: { in: ['matched', 'completed'] } } }),
      prisma.escalationLog.count({ where: { electionId: eid, kind: 'no_start' } }),
      prisma.ward.count(),
      election ? prisma.wardReportCard.count({ where: { electionId: election.id } }) : 0,
    ]);
  // A WhatsApp nudge that fell back to SMS counts once (the SMS row carries the outcome).
  const logicalSent = nudgesSent - (await prisma.nudge.count({ where: { state: 'fell_back' } }));
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  res.json({
    election: election && { id: election.id, name: election.name, date: election.date },
    metrics: {
      buddyRiderPairs: { value: riders, target: 200 },
      pvcConfirmationRate: { value: pct(ridersConfirmed, riders), target: 70, unit: '%' },
      // pilot target is measured over units with a verified reporter
      unitsWithTrackerTap: { value: pct(unitsWithTap, unitsCovered), target: 80, unit: '%' },
      nudgeDeliveryRate: { value: pct(nudgesDelivered, logicalSent), target: 90, unit: '%' },
      assistConfirmed: { value: assistMatched, target: 20 },
      escalationsSent: { value: escalations },
      wardsWithReportCard: { value: pct(cards, wards), target: 100, unit: '%' },
    },
    totals: { buddies, riders, unitsTotal, unitsCovered, wards },
    escalationsUndelivered: await prisma.escalationLog.count({ where: { electionId: eid, notifiedAt: null } }),
    llm: await getLlmHealth(),
  });
});

// ---- Elections ------------------------------------------------------------------------
// Edits change only the fields sent, so the patch schema has no defaults (zod 4 applies defaults inside optional fields).
const electionPatch = z.object({
  name: z.string().min(3),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  pollOpenTime: hhmm,
  escalationThreshold: hhmm,
  escalationOverrides: z.record(z.string(), hhmm),
  pvcCollectionDeadline: z.string().datetime({ offset: true }),
}).partial();
const electionInput = electionPatch.required({ name: true, date: true }).extend({
  pollOpenTime: hhmm.default('08:30'),
  escalationThreshold: hhmm.default('10:00'),
  escalationOverrides: z.record(z.string(), hhmm).default({}),
});

adminRouter.get('/elections', async (_req, res) => res.json(await prisma.election.findMany({ orderBy: { date: 'desc' } })));

adminRouter.post('/elections', requireStaff('admin'), async (req, res) => {
  const i = body(req, electionInput);
  res.status(201).json(await prisma.election.create({ data: { ...i, date: new Date(i.date), pvcCollectionDeadline: i.pvcCollectionDeadline ? new Date(i.pvcCollectionDeadline) : null } }));
});

adminRouter.patch('/elections/:id', requireStaff('admin', 'inec'), async (req, res) => {
  const i = body(req, electionPatch);
  res.json(
    await prisma.election.update({
      where: { id: String(req.params.id) },
      data: { ...i, date: i.date ? new Date(i.date) : undefined, pvcCollectionDeadline: i.pvcCollectionDeadline ? new Date(i.pvcCollectionDeadline) : undefined },
    }),
  );
});

adminRouter.post('/elections/:id/activate', requireStaff('admin'), async (req, res) => {
  const e = await activateElection(String(req.params.id));
  res.json({ activated: e.id, activatedAt: e.activatedAt });
});

// ---- INEC open data import (wards, units, boundaries) ---------------------------------------
const wardImport = z.object({
  inecWardCode: z.string(),
  name: z.string(),
  lga: z.string(),
  state: z.string(),
  registeredVoters: z.number().int().nonnegative().optional(),
  pvcCollectedEst: z.number().int().nonnegative().optional(),
  historicalTurnoutPct: z.number().min(0).max(100).optional(),
  inecOfficePhone: z.string().optional(),
  boundary: z.any().optional(),
});

adminRouter.post('/import/wards', requireStaff('admin', 'inec'), async (req, res) => {
  const { wards } = body(req, z.object({ wards: z.array(wardImport).min(1).max(5000) }));
  for (const w of wards) {
    const saved = await prisma.ward.upsert({ where: { inecWardCode: w.inecWardCode }, create: w, update: w });
    await recomputeWardReadiness(saved.id);
  }
  res.json({ upserted: wards.length });
});

const unitImport = z.object({
  inecPuCode: z.string(),
  inecWardCode: z.string(),
  name: z.string(),
  address: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  distanceToCollationKm: z.number().nonnegative().optional(),
  histLateOpeningRate: z.number().min(0).max(1).optional(),
  bvasFailuresPrior: z.number().int().nonnegative().optional(),
  floodedPrior: z.boolean().optional(),
  insecurityLevel: z.number().min(0).max(1).optional(),
  relocated: z.boolean().optional(),
  relocationNotice: z.string().optional(),
});

adminRouter.post('/import/units', requireStaff('admin', 'inec'), async (req, res) => {
  const { units } = body(req, z.object({ units: z.array(unitImport).min(1).max(10000) }));
  const codes = [...new Set(units.map((u) => u.inecWardCode))];
  const wards = await prisma.ward.findMany({ where: { inecWardCode: { in: codes } } });
  const wardId = new Map(wards.map((w) => [w.inecWardCode, w.id]));
  const missing = codes.filter((c) => !wardId.has(c));
  if (missing.length) throw badRequest('Unknown ward codes', missing);
  for (const { inecWardCode, ...u } of units) {
    const data = { ...u, puDigits: puDigits(u.inecPuCode), wardId: wardId.get(inecWardCode)! };
    await prisma.pollingUnit.upsert({ where: { inecPuCode: u.inecPuCode }, create: data, update: data });
  }
  for (const id of wardId.values()) await recomputeWardReadiness(id);
  res.json({ upserted: units.length });
});

/** Update aggregates for a ward (e.g. new INEC PVC collection figures). */
adminRouter.patch('/wards/:code', requireStaff('admin', 'inec', 'cso'), async (req, res) => {
  const i = body(req, patchOf(wardImport.omit({ inecWardCode: true })));
  const w = await prisma.ward.update({ where: { inecWardCode: String(req.params.code) }, data: i });
  res.json(await recomputeWardReadiness(w.id));
});

adminRouter.post('/wards/:code/results', requireStaff('admin', 'inec'), async (req, res) => {
  const i = body(req, z.object({ votesCast: z.number().int().nonnegative(), registered: z.number().int().positive(), electionId: z.string().optional() }));
  const ward = await prisma.ward.findUnique({ where: { inecWardCode: String(req.params.code) } });
  if (!ward) throw notFound('Ward not found');
  const electionId = i.electionId ?? (await requireActiveElection()).id;
  const r = await prisma.wardResult.upsert({
    where: { wardId_electionId: { wardId: ward.id, electionId } },
    create: { wardId: ward.id, electionId, votesCast: i.votesCast, registered: i.registered },
    update: { votesCast: i.votesCast, registered: i.registered },
  });
  res.status(201).json(r);
});

// ---- Field reporters -------------------------------------------------------------------------
adminRouter.get('/reporters', async (req, res) => {
  const { unitCode } = query(req, z.object({ unitCode: z.string().optional() }));
  const rs = await prisma.fieldReporter.findMany({ where: unitCode ? { unit: { inecPuCode: unitCode } } : {}, include: { unit: true }, orderBy: { createdAt: 'desc' } });
  res.json(rs.map((r) => ({ id: r.id, name: r.name, role: r.role, verified: r.verified, locked: !!r.lockedAt, unit: { code: r.unit.inecPuCode, name: r.unit.name } })));
});

const REPORTER_PIN_LENGTH = 6;
/** Only INEC, CSO and admin can vouch for a reporter (a fake tap can suppress an escalation). */
const VERIFIERS = ['admin', 'inec', 'cso'];

/**
 * Onboard a corps member / observer / ad-hoc staff. Unverified by default:
 * taps are refused until INEC, a CSO or an admin verifies the reporter.
 * The 6-digit USSD PIN is returned ONCE.
 */
adminRouter.post('/reporters', requireStaff('admin', 'inec', 'cso', 'coordinator'), async (req, res) => {
  const p = principalOf(req, 'staff');
  const i = body(req, z.object({ phone: phoneField, name: z.string().optional(), role: z.enum(['corps', 'observer', 'adhoc', 'volunteer']), unitCode: z.string(), verified: z.boolean().default(false) }));
  if (i.verified && !VERIFIERS.includes(p.role)) throw forbidden('Only INEC, CSO or admin staff can verify reporters');
  const unit = await prisma.pollingUnit.findUnique({ where: { inecPuCode: i.unitCode } });
  if (!unit) throw badRequest('Unknown unit code');
  const pf = phoneFields(i.phone);
  if (await prisma.fieldReporter.findUnique({ where: { phoneHash: pf.phoneHash } })) throw conflict('Reporter already registered');
  const pin = randomDigits(REPORTER_PIN_LENGTH);
  const r = await prisma.fieldReporter.create({ data: { ...pf, name: i.name, role: i.role, unitId: unit.id, verified: i.verified, pinHash: hashPin(pin) } });
  res.status(201).json({ id: r.id, pin, verified: r.verified, note: 'Share this PIN with the reporter privately. It is not stored in plain text and cannot be shown again.' });
});

adminRouter.patch('/reporters/:id', requireStaff('admin', 'inec', 'cso', 'coordinator'), async (req, res) => {
  const p = principalOf(req, 'staff');
  const i = body(req, z.object({ verified: z.boolean().optional(), unitCode: z.string().optional(), resetPin: z.boolean().optional() }));
  const data: Record<string, unknown> = {};
  if (i.verified !== undefined) {
    if (!VERIFIERS.includes(p.role)) throw forbidden('Only INEC, CSO or admin staff can verify reporters');
    data.verified = i.verified;
  }
  if (i.unitCode) {
    const u = await prisma.pollingUnit.findUnique({ where: { inecPuCode: i.unitCode } });
    if (!u) throw badRequest('Unknown unit code');
    data.unitId = u.id;
  }
  let pin: string | undefined;
  if (i.resetPin) {
    pin = randomDigits(REPORTER_PIN_LENGTH);
    Object.assign(data, { pinHash: hashPin(pin), pinFailures: 0, lockedAt: null });
  }
  const r = await prisma.fieldReporter.update({ where: { id: String(req.params.id) }, data });
  res.json({ id: r.id, verified: r.verified, locked: !!r.lockedAt, ...(pin ? { pin } : {}) });
});

// ---- Observer contacts (escalation recipients) ----------------------------------------------------
adminRouter.get('/observers', async (_req, res) => {
  const cs = await prisma.observerContact.findMany({ include: { ward: true } });
  res.json(cs.map((c) => ({ id: c.id, organisation: c.organisation, kind: c.kind, name: c.name, email: c.email, hasPhone: !!c.phoneEnc, active: c.active, ward: c.ward?.inecWardCode ?? null })));
});

adminRouter.post('/observers', requireStaff('admin', 'inec', 'cso'), async (req, res) => {
  const i = body(req, z.object({ organisation: z.string(), kind: z.enum(['inec', 'cso']), name: z.string().optional(), phone: phoneField.optional(), email: z.string().email().optional(), wardCode: z.string().optional() }));
  const ward = i.wardCode ? await prisma.ward.findUnique({ where: { inecWardCode: i.wardCode } }) : null;
  if (i.wardCode && !ward) throw badRequest('Unknown ward code');
  const c = await prisma.observerContact.create({
    data: { organisation: i.organisation, kind: i.kind, name: i.name, email: i.email, phoneEnc: i.phone ? phoneFields(i.phone).phoneEnc : null, wardId: ward?.id ?? null },
  });
  res.status(201).json({ id: c.id });
});

adminRouter.delete('/observers/:id', requireStaff('admin', 'inec', 'cso'), async (req, res) => {
  await prisma.observerContact.update({ where: { id: String(req.params.id) }, data: { active: false } });
  res.status(204).end();
});

// ---- Escalations ---------------------------------------------------------------------------------
adminRouter.get('/escalations', async (_req, res) => {
  const election = await requireActiveElection();
  res.json(
    await prisma.escalationLog.findMany({
      where: { electionId: election.id },
      include: { unit: { include: { ward: true } } },
      orderBy: { triggeredAt: 'desc' },
    }),
  );
});

adminRouter.post('/escalations/:id/ack', async (req, res) => {
  const p = principalOf(req, 'staff');
  res.json(await acknowledgeEscalation(String(req.params.id), p.id));
});

// ---- Volunteers & assist (accessibility layer, checklist escalations) ------------------------------------
adminRouter.post('/volunteers', requireStaff('admin', 'cso', 'coordinator'), async (req, res) => {
  const i = body(req, z.object({ phone: phoneField, name: z.string(), wardCode: z.string(), assistTypes: z.array(z.enum(['audio', 'nsl', 'physical'])).default(['physical']), trained: z.boolean().default(false), isCoordinator: z.boolean().default(false) }));
  const ward = await prisma.ward.findUnique({ where: { inecWardCode: i.wardCode } });
  if (!ward) throw badRequest('Unknown ward code');
  const v = await prisma.volunteer.create({ data: { ...phoneFields(i.phone), name: i.name, wardId: ward.id, assistTypes: i.assistTypes, trained: i.trained, isCoordinator: i.isCoordinator } });
  res.status(201).json({ id: v.id });
});

adminRouter.get('/volunteers', async (req, res) => {
  const { wardCode } = query(req, z.object({ wardCode: z.string().optional() }));
  const vs = await prisma.volunteer.findMany({ where: wardCode ? { ward: { inecWardCode: wardCode } } : {}, include: { ward: true, _count: { select: { assists: true } } } });
  res.json(vs.map((v) => ({ id: v.id, name: v.name, ward: v.ward.inecWardCode, assistTypes: v.assistTypes, trained: v.trained, isCoordinator: v.isCoordinator, active: v.active, assists: v._count.assists })));
});

adminRouter.get('/assists', requireStaff('admin', 'cso', 'coordinator'), async (req, res) => {
  const p = principalOf(req, 'staff');
  // Rider names only go to the people arranging the in-person help
  const showNames = p.role === 'admin' || p.role === 'coordinator';
  const { status } = query(req, z.object({ status: z.enum(['open', 'matched', 'completed', 'cancelled']).optional() }));
  const as = await prisma.assistRequest.findMany({ where: { status }, include: { rider: { include: { ward: true, unit: true } }, volunteer: true }, orderBy: { createdAt: 'desc' }, take: 200 });
  res.json(as.map((a) => ({ id: a.id, type: a.type, reason: a.reason, note: showNames ? a.note : null, status: a.status, createdAt: a.createdAt, notifiedAt: a.notifiedAt, ward: a.rider.ward.inecWardCode, unit: a.rider.unit?.inecPuCode ?? null, riderName: showNames ? a.rider.name : null, volunteer: a.volunteer && { id: a.volunteer.id, name: a.volunteer.name } })));
});

adminRouter.patch('/assists/:id', requireStaff('admin', 'cso', 'coordinator'), async (req, res) => {
  const i = body(req, z.object({ status: z.enum(['open', 'matched', 'completed', 'cancelled']).optional(), volunteerId: z.string().optional() }));
  res.json(await prisma.assistRequest.update({ where: { id: String(req.params.id) }, data: { ...i, ...(i.volunteerId ? { matchedAt: new Date(), status: i.status ?? 'matched' } : {}) } }));
});

/** A coordinator registers someone who needs a Buddy; the matching job pairs them in-ward. */
adminRouter.post('/riders/unmatched', requireStaff('admin', 'cso', 'coordinator'), async (req, res) => {
  const i = body(req, z.object({
    wardCode: z.string(),
    unitCode: z.string().optional(),
    name: z.string().max(60).optional(),
    pvcStatus: z.enum(['unknown', 'confirmed', 'uncollected']).default('unknown'),
    assistNeeded: z.boolean().default(false),
    assistType: z.enum(['none', 'audio', 'nsl', 'physical']).default('none'),
    /** the person agreed that their assistance need may be recorded */
    assistConsent: z.boolean().optional(),
    availability: z.enum(['morning', 'afternoon', 'evening', 'anytime']).default('anytime'),
  }));
  const r = await createUnmatchedRider({ ...i, inecWardCode: i.wardCode, inecPuCode: i.unitCode });
  res.status(201).json({ id: r.id, awaitingMatch: true });
});

/** A coordinator ends a pairing on the Rider's request, using the Rider's release code. */
adminRouter.post('/riders/release', requireStaff('admin', 'cso', 'coordinator'), async (req, res) => {
  const { releaseCode } = body(req, z.object({ releaseCode: z.string().min(4).max(12) }));
  const r = await dissolveByReleaseCode(releaseCode);
  if (!r) throw notFound('No active pairing with that code');
  res.json({ dissolved: true });
});

// ---- Media (audio guides, NSL clips) -----------------------------------------------------------------
adminRouter.post('/media', requireStaff('admin', 'cso'), async (req, res) => {
  const i = body(req, z.object({ kind: z.enum(['audio', 'nsl_video']), topic: z.enum(['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights']), language: lang.optional(), title: z.string(), url: z.string().url(), durationS: z.number().int().optional(), reviewedBy: z.string().optional() }));
  // one audio guide per topic and language: a new one replaces the old (NSL clips are language-less and stack)
  if (i.kind === 'audio' && i.language) {
    const [, created] = await prisma.$transaction([
      prisma.mediaAsset.deleteMany({ where: { kind: 'audio', topic: i.topic, language: i.language } }),
      prisma.mediaAsset.create({ data: i }),
    ]);
    return res.status(201).json(created);
  }
  res.status(201).json(await prisma.mediaAsset.create({ data: i }));
});

// ---- Last Mile Fund (sponsor ledger) ---------------------------------------------------------------------
adminRouter.get('/fund', async (_req, res) => {
  const [contrib, disb, sponsors, recent] = await Promise.all([
    prisma.fundContribution.aggregate({ _sum: { amountNgn: true } }),
    prisma.fundDisbursement.aggregate({ _sum: { amountNgn: true } }),
    prisma.sponsor.findMany({ include: { contributions: true } }),
    prisma.fundDisbursement.findMany({ include: { ward: true }, orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  const inN = contrib._sum.amountNgn ?? 0;
  const outN = disb._sum.amountNgn ?? 0;
  res.json({
    balanceNgn: inN - outN,
    contributedNgn: inN,
    disbursedNgn: outN,
    sponsors: sponsors.map((s) => ({ id: s.id, name: s.name, totalNgn: s.contributions.reduce((a, c) => a + c.amountNgn, 0) })),
    disbursements: recent.map((d) => ({ id: d.id, ward: d.ward.inecWardCode, amountNgn: d.amountNgn, purpose: d.purpose, fromBand: d.fromBand, toBand: d.toBand, verifiedBy: d.verifiedBy, createdAt: d.createdAt })),
  });
});

adminRouter.post('/fund/contributions', requireStaff('admin'), async (req, res) => {
  const i = body(req, z.object({ sponsorName: z.string(), amountNgn: z.number().int().positive(), note: z.string().optional() }));
  const sponsor = (await prisma.sponsor.findFirst({ where: { name: i.sponsorName } })) ?? (await prisma.sponsor.create({ data: { name: i.sponsorName } }));
  res.status(201).json(await prisma.fundContribution.create({ data: { sponsorId: sponsor.id, amountNgn: i.amountNgn, note: i.note } }));
});

/** Only wards whose report card moved from red (baseline) to green are eligible. */
adminRouter.post('/fund/disbursements', requireStaff('admin'), async (req, res) => {
  const i = body(req, z.object({ wardCode: z.string(), amountNgn: z.number().int().positive(), purpose: z.string().min(3), verifiedBy: z.string().min(2) }));
  const election = await requireActiveElection();
  const ward = await prisma.ward.findUnique({ where: { inecWardCode: i.wardCode } });
  if (!ward) throw notFound('Ward not found');
  const card = await prisma.wardReportCard.findUnique({ where: { wardId_electionId: { wardId: ward.id, electionId: election.id } } });
  // baseline = the ward's card when the election was activated (start of the campaign)
  if (!card?.baselineBand) throw badRequest('No baseline recorded for this ward; it is captured when the election is activated');
  if (card.baselineBand !== 'red' || card.band !== 'green') {
    throw badRequest(`Ward is not eligible: needs red -> green, has ${card.baselineBand} -> ${card.band}`);
  }
  // serialise disbursements so two concurrent requests cannot overdraw the fund
  const d = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('last_mile_fund'))`;
    const inN = (await tx.fundContribution.aggregate({ _sum: { amountNgn: true } }))._sum.amountNgn ?? 0;
    const outN = (await tx.fundDisbursement.aggregate({ _sum: { amountNgn: true } }))._sum.amountNgn ?? 0;
    if (i.amountNgn > inN - outN) throw badRequest('Insufficient fund balance');
    return tx.fundDisbursement.create({ data: { wardId: ward.id, electionId: election.id, amountNgn: i.amountNgn, purpose: i.purpose, fromBand: 'red', toBand: 'green', verifiedBy: i.verifiedBy } });
  });
  res.status(201).json(d);
});

// ---- Staff users ---------------------------------------------------------------------------------------
adminRouter.post('/staff', requireStaff('admin'), async (req, res) => {
  const i = body(req, z.object({ phone: phoneField, name: z.string(), organisation: z.string().optional(), role: z.enum(['admin', 'inec', 'cso', 'coordinator']) }));
  const s = await prisma.staffUser.create({ data: { phoneHash: phoneFields(i.phone).phoneHash, name: i.name, organisation: i.organisation, role: i.role } });
  res.status(201).json({ id: s.id });
});

adminRouter.patch('/staff/:id', requireStaff('admin'), async (req, res) => {
  const i = body(req, z.object({ active: z.boolean().optional(), role: z.enum(['admin', 'inec', 'cso', 'coordinator']).optional() }));
  const id = String(req.params.id);
  const s = await prisma.staffUser.update({
    where: { id },
    data: { ...i, ...(i.active === false ? { deactivatedAt: new Date() } : i.active ? { deactivatedAt: null } : {}) },
  });
  await forgetStaff(id); // takes effect on the next request, not after the cache expires
  res.json({ id: s.id, active: s.active, role: s.role });
});

// ---- Manual job triggers (also run on schedule by the worker) ------------------------------------------
adminRouter.post('/jobs/:job', requireStaff('admin', 'inec', 'cso'), async (req, res) => {
  const job = String(req.params.job);
  const sync = req.query.sync === 'true';
  const election = await requireActiveElection();
  const run: Record<string, () => Promise<unknown>> = {
    'risk-score': () => scoreAllUnits(election),
    'briefings-t48': () => sendRiskBriefings(election, 't48'),
    'briefings-morning': () => sendRiskBriefings(election, 'morning'),
    'report-cards': () => computeAllCards(election),
    'escalation-check': () => runEscalationCheck(election).then((r) => r.length),
    rematch: () => rematchWaitingRiders(),
  };
  const map: Record<string, [Parameters<typeof queue>[0], string, object?]> = {
    'risk-score': ['risk', 'score-all'],
    'briefings-t48': ['risk', 'briefings', { round: 't48' }],
    'briefings-morning': ['risk', 'briefings', { round: 'morning' }],
    'report-cards': ['reports', 'compute'],
    'escalation-check': ['escalation', 'check'],
    rematch: ['buddy', 'rematch'],
  };
  if (!run[job]) throw notFound(`Unknown job ${job}. Valid: ${Object.keys(run).join(', ')}`);
  if (sync) return res.json({ job, result: await run[job]!() });
  const [q, name, data] = map[job]!;
  const j = await queue(q).add(name, data ?? {});
  res.status(202).json({ job, queued: j.id });
});
