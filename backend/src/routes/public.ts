/**
 * Public, unauthenticated read APIs: Gap Map, polling units, Ward Report Cards,
 * accessibility media. Everything here is ward/unit aggregate data, never
 * individual voters (Build Doc §9 privacy constraints).
 */
import { microCache } from '../lib/microCache.js';
import { Router } from 'express';
import { z } from 'zod';
import { notFound } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { query } from '../lib/validate.js';
import { activeElection } from '../services/elections.js';
import { renderCardSvg } from '../services/reportCard.js';
import { type StoredRisk } from '../services/risk.js';
import { readinessBand, reportCardScore, riskBand } from '../services/scoring.js';
import { describeStatus, getUnitStatus } from '../services/tracker.js';

export const publicRouter = Router();
// Live unit status may be 5 s old; everything else here changes slowly (PUBLIC_CACHE=true only).
publicRouter.use(microCache((path) => (path.endsWith('/status') ? 5_000 : 30_000)));

const wardFilter = z.object({ state: z.string().optional(), lga: z.string().optional() });

function wardView(w: {
  inecWardCode: string;
  name: string;
  lga: string;
  state: string;
  registeredVoters: number;
  pvcCoveragePct: number;
  historicalTurnoutPct: number;
  relocatedUnitCount: number;
  readinessScore: number;
  riskScore: number | null;
  updatedAt: Date;
  _count?: { units: number };
}) {
  return {
    code: w.inecWardCode,
    name: w.name,
    lga: w.lga,
    state: w.state,
    registeredVoters: w.registeredVoters,
    pvcCoveragePct: w.pvcCoveragePct,
    historicalTurnoutPct: w.historicalTurnoutPct,
    unitCount: w._count?.units,
    relocatedUnitCount: w.relocatedUnitCount,
    readinessScore: w.readinessScore,
    readinessBand: readinessBand(w.readinessScore),
    riskScore: w.riskScore,
    riskBand: w.riskScore == null ? null : riskBand(w.riskScore),
    updatedAt: w.updatedAt,
  };
}

/** Include clause for a unit's state in the active election (none if no active election). */
async function activeStateInclude() {
  const e = await activeElection();
  return { states: { where: { electionId: e?.id ?? '__none__' } } };
}

// ---- Gap Map -------------------------------------------------------------------
publicRouter.get('/gapmap/wards', async (req, res) => {
  const f = query(req, wardFilter);
  const wards = await prisma.ward.findMany({
    where: { state: f.state, lga: f.lga },
    include: { _count: { select: { units: true } } },
    orderBy: [{ state: 'asc' }, { lga: 'asc' }, { name: 'asc' }],
  });
  res.json(wards.map(wardView));
});

/** GeoJSON FeatureCollection for Leaflet. Wards without a loaded boundary are omitted from features. */
publicRouter.get('/gapmap/wards.geojson', async (req, res) => {
  const f = query(req, wardFilter);
  const wards = await prisma.ward.findMany({ where: { state: f.state, lga: f.lga }, include: { _count: { select: { units: true } } } });
  res.type('application/geo+json').json({
    type: 'FeatureCollection',
    features: wards.filter((w) => w.boundary).map((w) => ({ type: 'Feature', id: w.inecWardCode, geometry: w.boundary, properties: wardView(w) })),
  });
});

publicRouter.get('/gapmap/summary', async (_req, res) => {
  const wards = await prisma.ward.findMany({ select: { state: true, lga: true, readinessScore: true, riskScore: true, registeredVoters: true, pvcCollectedEst: true } });
  const by = new Map<string, { state: string; lga: string; wards: number; red: number; amber: number; green: number; registered: number; pvc: number }>();
  for (const w of wards) {
    const k = `${w.state}|${w.lga}`;
    const e = by.get(k) ?? { state: w.state, lga: w.lga, wards: 0, red: 0, amber: 0, green: 0, registered: 0, pvc: 0 };
    e.wards++;
    e[readinessBand(w.readinessScore)]++;
    e.registered += w.registeredVoters;
    e.pvc += w.pvcCollectedEst;
    by.set(k, e);
  }
  res.json([...by.values()].map((e) => ({ ...e, pvcCoveragePct: e.registered ? Math.round((e.pvc / e.registered) * 1000) / 10 : 0 })));
});

publicRouter.get('/gapmap/wards/:code', async (req, res) => {
  const w = await prisma.ward.findUnique({
    where: { inecWardCode: String(req.params.code) },
    include: { _count: { select: { units: true } }, units: { orderBy: { inecPuCode: 'asc' }, include: await activeStateInclude() } },
  });
  if (!w) throw notFound('Ward not found');
  res.json({
    ...wardView(w),
    inecOfficePhone: w.inecOfficePhone,
    units: w.units.map((u) => unitView(u)),
  });
});

// ---- Polling units ----------------------------------------------------------------
function unitView(u: {
  inecPuCode: string;
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  relocated: boolean;
  relocationNotice: string | null;
  riskScore: number | null;
  riskFactors: unknown;
  states?: { currentStatus: string; statusUpdatedAt: Date | null; votingStartedAt: Date | null }[];
}) {
  const rf = u.riskFactors as StoredRisk | null;
  const st = u.states?.[0];
  return {
    code: u.inecPuCode,
    name: u.name,
    address: u.address,
    lat: u.lat,
    lng: u.lng,
    relocated: u.relocated,
    relocationNotice: u.relocationNotice,
    risk: u.riskScore == null ? null : { score: u.riskScore, band: riskBand(u.riskScore), explanation: rf?.explanation, topReasons: rf?.top?.map((f) => f.reason) ?? [] },
    // live state belongs to the active election only
    status: st?.currentStatus ?? 'unknown',
    statusUpdatedAt: st?.statusUpdatedAt ?? null,
    votingStartedAt: st?.votingStartedAt ?? null,
  };
}

publicRouter.get('/units', async (req, res) => {
  const { wardCode, q } = query(req, z.object({ wardCode: z.string().optional(), q: z.string().optional() }));
  const units = await prisma.pollingUnit.findMany({
    where: {
      ...(wardCode ? { ward: { inecWardCode: wardCode } } : {}),
      ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { inecPuCode: { contains: q } }] } : {}),
    },
    take: 200,
    orderBy: { inecPuCode: 'asc' },
    include: await activeStateInclude(),
  });
  res.json(units.map(unitView));
});

publicRouter.get('/units/:code', async (req, res) => {
  const u = await prisma.pollingUnit.findUnique({ where: { inecPuCode: String(req.params.code) }, include: { ward: true, ...(await activeStateInclude()) } });
  if (!u) throw notFound('Polling unit not found');
  const live = await getUnitStatus(u.inecPuCode);
  res.json({ ...unitView(u), ward: { code: u.ward.inecWardCode, name: u.ward.name, lga: u.ward.lga, state: u.ward.state }, live });
});

/** Live status, served from Redis. `stale: true` => show "Last confirmed at [time]". */
publicRouter.get('/units/:code/status', async (req, res) => {
  const v = await getUnitStatus(String(req.params.code));
  if (!v) throw notFound('Polling unit not found');
  res.json({ ...v, text: describeStatus(v) });
});

// ---- Ward Report Card ---------------------------------------------------------------
async function electionFromQuery(electionId?: string) {
  if (electionId) return prisma.election.findUnique({ where: { id: electionId } });
  return activeElection();
}

publicRouter.get('/reports/wards', async (req, res) => {
  const f = query(req, wardFilter.extend({ electionId: z.string().optional() }));
  const election = await electionFromQuery(f.electionId);
  if (!election) throw notFound('No election');
  const cards = await prisma.wardReportCard.findMany({
    where: { electionId: election.id, ward: { state: f.state, lga: f.lga } },
    include: { ward: true },
    orderBy: [{ score: 'desc' }],
  });
  res.json({
    election: { id: election.id, name: election.name, date: election.date },
    wards: cards.map((c) => ({
      code: c.ward.inecWardCode,
      name: c.ward.name,
      lga: c.ward.lga,
      state: c.ward.state,
      score: c.score,
      band: c.band,
      lgaRank: c.lgaRank,
      readinessScore: c.readinessScore,
      avgOpeningMinutes: c.avgOpeningMinutes,
      turnoutPct: c.turnoutPct,
      lastComputedAt: c.lastComputedAt,
    })),
  });
});

publicRouter.get('/reports/wards/:code', async (req, res) => {
  const { electionId } = query(req, z.object({ electionId: z.string().optional() }));
  const ward = await prisma.ward.findUnique({ where: { inecWardCode: String(req.params.code) } });
  if (!ward) throw notFound('Ward not found');
  const election = await electionFromQuery(electionId);
  const history = await prisma.wardReportCard.findMany({ where: { wardId: ward.id }, include: { election: true }, orderBy: { election: { date: 'asc' } } });
  const current = history.find((c) => c.electionId === election?.id) ?? history.at(-1) ?? null;
  const neighbours = current
    ? await prisma.wardReportCard.findMany({
        where: { electionId: current.electionId, ward: { lga: ward.lga, state: ward.state } },
        include: { ward: true },
        orderBy: { lgaRank: 'asc' },
      })
    : [];
  const breakdown = current && reportCardScore({ readiness: current.readinessScore, avgOpeningMinutes: current.avgOpeningMinutes, turnoutPct: current.turnoutPct });
  const escalations = current
    ? await prisma.escalationLog.findMany({
        where: { electionId: current.electionId, unit: { wardId: ward.id } },
        include: { unit: true },
        orderBy: { triggeredAt: 'asc' },
      })
    : [];
  res.json({
    ward: { code: ward.inecWardCode, name: ward.name, lga: ward.lga, state: ward.state },
    current: current && {
      electionId: current.electionId,
      electionName: current.election.name,
      score: current.score,
      band: current.band,
      baselineBand: current.baselineBand,
      baselineScore: current.baselineScore,
      lgaRank: current.lgaRank,
      lgaWardCount: neighbours.length,
      components: breakdown?.components,
      weights: breakdown?.weights,
      readinessScore: current.readinessScore,
      avgOpeningMinutes: current.avgOpeningMinutes,
      unitsOpened: current.unitsOpened,
      unitsTotal: current.unitsTotal,
      turnoutPct: current.turnoutPct,
      escalations: current.escalations,
      lastComputedAt: current.lastComputedAt,
    },
    history: history.map((h) => ({ electionId: h.electionId, electionName: h.election.name, date: h.election.date, score: h.score, band: h.band })),
    lgaRanking: neighbours.map((n) => ({ code: n.ward.inecWardCode, name: n.ward.name, score: n.score, band: n.band, rank: n.lgaRank })),
    escalationLog: escalations.map((e) => ({ unitCode: e.unit.inecPuCode, unitName: e.unit.name, kind: e.kind, triggeredAt: e.triggeredAt, thresholdTime: e.thresholdTime, acknowledged: e.acknowledged })),
    source: 'Crowdsourced tracker reports and INEC public data. Scores operational performance only; does not assess results or individuals.',
  });
});

publicRouter.get('/reports/wards/:code/card.svg', async (req, res) => {
  const ward = await prisma.ward.findUnique({ where: { inecWardCode: String(req.params.code) } });
  if (!ward) throw notFound('Ward not found');
  const election = await activeElection();
  const card = await prisma.wardReportCard.findFirst({
    where: { wardId: ward.id, ...(election ? { electionId: election.id } : {}) },
    include: { election: true },
    orderBy: { lastComputedAt: 'desc' },
  });
  if (!card) throw notFound('No report card computed yet');
  res.set('Cache-Control', 'public, max-age=300').type('image/svg+xml').send(
    renderCardSvg({
      wardName: ward.name,
      lga: ward.lga,
      state: ward.state,
      score: card.score,
      band: card.band,
      readiness: card.readinessScore,
      opening: card.avgOpeningMinutes,
      turnout: card.turnoutPct,
      electionName: card.election.name,
    }),
  );
});

/** Public escalation feed (Feature 3.3 step 3: "logs the event publicly"). */
publicRouter.get('/escalations', async (req, res) => {
  const { wardCode } = query(req, z.object({ wardCode: z.string().optional() }));
  const election = await activeElection();
  if (!election) return res.json([]);
  const logs = await prisma.escalationLog.findMany({
    where: { electionId: election.id, ...(wardCode ? { unit: { ward: { inecWardCode: wardCode } } } : {}) },
    include: { unit: { include: { ward: true } } },
    // kind: "no_start" (no voting-started tap by the threshold) or "problem" (a reporter flagged one)
    orderBy: { triggeredAt: 'desc' },
    take: 500,
  });
  res.json(
    logs.map((l) => ({
      id: l.id,
      unitCode: l.unit.inecPuCode,
      unitName: l.unit.name,
      ward: { code: l.unit.ward.inecWardCode, name: l.unit.ward.name, lga: l.unit.ward.lga },
      kind: l.kind,
      triggeredAt: l.triggeredAt,
      thresholdTime: l.thresholdTime,
      lastStatus: l.lastStatus,
      acknowledged: l.acknowledged,
    })),
  );
});

// ---- Accessibility layer -------------------------------------------------------------
publicRouter.get('/media', async (req, res) => {
  const f = query(req, z.object({ topic: z.string().optional(), language: z.enum(['en', 'pcm', 'ha', 'yo', 'ig']).optional(), kind: z.enum(['audio', 'nsl_video']).optional() }));
  const assets = await prisma.mediaAsset.findMany({
    where: { topic: f.topic, kind: f.kind, ...(f.language ? { OR: [{ language: f.language }, { language: null }] } : {}) },
    orderBy: [{ topic: 'asc' }, { kind: 'asc' }],
  });
  res.json(assets);
});

publicRouter.get('/elections/active', async (_req, res) => {
  const e = await activeElection();
  res.json(e && { id: e.id, name: e.name, date: e.date, pollOpenTime: e.pollOpenTime, escalationThreshold: e.escalationThreshold, pvcCollectionDeadline: e.pvcCollectionDeadline });
});
