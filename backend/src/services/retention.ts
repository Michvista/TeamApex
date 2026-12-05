/**
 * Data retention (Build Doc §9, §12): event-level data is deleted 90 days
 * after the election; aggregate ward scores (Ward, WardReportCard) are kept.
 *
 * Per expired election:
 *   - tracker taps, unit election state, escalation logs (counts survive on the report card)
 *   - nudges sent up to the day after the election
 *   - assist requests (they carry free-text notes)
 *   - Rider names (the pair may continue, but the name is no longer needed)
 * Always:
 *   - taps that never had an election id, older than the retention window
 *   - dissolved Riders, retention window after they were dissolved
 * Buddy accounts are kept until the Buddy deletes them (DELETE /v1/buddies/me).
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
    const results = await prisma.$transaction([
      prisma.unitStatus.deleteMany({ where: { electionId: e.id } }),
      prisma.unitElectionState.deleteMany({ where: { electionId: e.id } }),
      prisma.escalationLog.deleteMany({ where: { electionId: e.id } }),
      prisma.nudge.deleteMany({ where: { createdAt: { lt: dayAfter } } }),
      prisma.assistRequest.deleteMany({ where: { createdAt: { lt: dayAfter } } }),
      prisma.rider.updateMany({ where: { createdAt: { lt: dayAfter }, name: { not: null } }, data: { name: null } }),
    ]);
    total += results.reduce((s, r) => s + r.count, 0);
  }
  const always = await prisma.$transaction([
    prisma.unitStatus.deleteMany({ where: { electionId: null, receivedAt: { lt: cutoff } } }),
    prisma.rider.deleteMany({ where: { dissolvedAt: { lt: cutoff } } }),
  ]);
  total += always.reduce((s, r) => s + r.count, 0);
  if (total) logger.info({ total }, 'purged expired event data');
  return total;
}
