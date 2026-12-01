/**
 * Data retention (Build Doc §9, §12): event-level data deleted 90 days after
 * the election; aggregate ward scores (Ward, WardReportCard) kept.
 */
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';

export async function purgeExpiredEventData(now = new Date()) {
  const cutoff = new Date(now.getTime() - env.DATA_RETENTION_DAYS * 86400000);
  const elections = await prisma.election.findMany({ where: { date: { lt: cutoff } } });
  let total = 0;
  for (const e of elections) {
    const dayAfter = new Date(e.date.getTime() + 2 * 86400000);
    const [a, b, c] = await prisma.$transaction([
      prisma.unitStatus.deleteMany({ where: { electionId: e.id } }),
      prisma.escalationLog.deleteMany({ where: { electionId: e.id } }),
      prisma.nudge.deleteMany({ where: { createdAt: { lt: dayAfter } } }),
    ]);
    total += a.count + b.count + c.count;
  }
  if (total) logger.info({ total }, 'purged expired event data');
  return total;
}
