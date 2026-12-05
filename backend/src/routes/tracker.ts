import { Router } from 'express';
import { z } from 'zod';
import { principalOf, requireKind } from '../lib/auth.js';
import { prisma } from '../lib/prisma.js';
import { body } from '../lib/validate.js';
import { getUnitStatus, recordTap, TAP_STATUSES } from '../services/tracker.js';

export const trackerRouter = Router();
trackerRouter.use(requireKind('reporter'));

const tap = z.object({
  status: z.enum(TAP_STATUSES as [string, ...string[]]),
  clientTimestamp: z.string().datetime({ offset: true }).optional(),
  clientId: z.string().min(8).max(100).optional(),
});

async function reporterOf(id: string) {
  return prisma.fieldReporter.findUniqueOrThrow({ where: { id } });
}

/** Single status tap from the web tracker. */
trackerRouter.post('/taps', async (req, res) => {
  const p = principalOf(req, 'reporter');
  const i = body(req, tap);
  const r = await recordTap(await reporterOf(p.id), { ...i, status: i.status as (typeof TAP_STATUSES)[number], channel: 'web' });
  res.status(r.duplicate ? 200 : 201).json(r);
});

/**
 * Drain the offline IndexedDB queue. Taps are applied in submission order;
 * each result is reported individually so the client can drop accepted ones.
 */
trackerRouter.post('/sync', async (req, res) => {
  const p = principalOf(req, 'reporter');
  const { taps } = body(req, z.object({ taps: z.array(tap.extend({ clientId: z.string().min(8).max(100) })).min(1).max(100) }));
  const reporter = await reporterOf(p.id);
  // compare instants, not strings: "…Z" and "…+01:00" timestamps must interleave correctly
  const t = (x: { clientTimestamp?: string }) => (x.clientTimestamp ? Date.parse(x.clientTimestamp) : Date.now());
  const sorted = [...taps].sort((a, b) => t(a) - t(b));
  const results = [];
  for (const t of sorted) {
    try {
      results.push({ clientId: t.clientId, ok: true, ...(await recordTap(reporter, { ...t, status: t.status as (typeof TAP_STATUSES)[number], channel: 'web' })) });
    } catch (e) {
      results.push({ clientId: t.clientId, ok: false, error: (e as Error).message });
    }
  }
  res.json({ results });
});

trackerRouter.get('/me', async (req, res) => {
  const p = principalOf(req, 'reporter');
  const r = await prisma.fieldReporter.findUniqueOrThrow({ where: { id: p.id }, include: { unit: { include: { ward: true } } } });
  const recent = await prisma.unitStatus.findMany({
    where: { unitId: r.unitId },
    orderBy: { timestamp: 'desc' },
    take: 20,
    select: { id: true, status: true, timestamp: true, syncedLate: true, channel: true, reporterId: true },
  });
  res.json({
    reporter: { id: r.id, name: r.name, role: r.role, verified: r.verified },
    unit: { code: r.unit.inecPuCode, name: r.unit.name, ward: r.unit.ward.name, lga: r.unit.ward.lga },
    live: await getUnitStatus(r.unit.inecPuCode),
    recent: recent.map((x) => ({ ...x, mine: x.reporterId === r.id, reporterId: undefined })),
    options: TAP_STATUSES,
  });
});
