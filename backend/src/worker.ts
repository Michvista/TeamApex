/**
 * Background worker: processes all BullMQ queues and registers the
 * repeatable schedules. Run alongside the API (`npm run start:worker`).
 */
import { Worker, type Job } from 'bullmq';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { bullConnection, bullPrefix, redis } from './lib/redis.js';
import { captureException, flushSentry, initSentry } from './lib/sentry.js';
import { closeQueues, queue, type DeliverJob, type QueueName } from './queues/index.js';
import { processInbound } from './routes/webhooks.js';
import { matchRider, notifyAssist, rematchWaitingRiders, sendChecklistReminders } from './services/buddy.js';
import { activeElection, isElectionDay } from './services/elections.js';
import { escalateProblem, runEscalationCheck, runStalledCheck } from './services/escalation.js';
import { deliverNudge, sendSmsFallback } from './services/messaging.js';
import { computeAllCards } from './services/reportCard.js';
import { purgeExpiredEventData } from './services/retention.js';
import { briefingRoundDue, scoreAllUnits, sendRiskBriefings } from './services/risk.js';
import { fanOutStatusChange, type TapStatus } from './services/tracker.js';

initSentry('worker');

type Processor = (job: Job) => Promise<unknown>;

export const processors: Record<QueueName, Processor> = {
  nudges: async (job) => {
    if (job.name === 'deliver') return (await deliverNudge(job.data as DeliverJob))?.id ?? null;
    if (job.name === 'sms-fallback') return (await sendSmsFallback(job.data.nudgeId))?.id ?? null;
  },
  tracker: async (job) => {
    if (job.name === 'status-changed') return fanOutStatusChange(job.data.unitId, job.data.status as TapStatus, new Date(job.data.timestamp));
  },
  risk: async (job) => {
    const e = await activeElection();
    if (job.name === 'score-all') {
      // nightly scoring only matters from T-7 days; manual triggers always run
      if (job.data?.scheduled && e && (e.date.getTime() - Date.now()) / 86400000 > 7) return 'skipped: before T-7';
      return scoreAllUnits(e);
    }
    if (!e) return 'no active election';
    if (job.name === 'briefings') return sendRiskBriefings(e, job.data.round);
    if (job.name === 'briefings-tick') {
      const round = briefingRoundDue(e);
      return round ? sendRiskBriefings(e, round) : 'not due';
    }
  },
  escalation: async (job) => {
    if (job.name === 'problem') return (await escalateProblem(job.data.unitId, job.data.electionId, new Date(job.data.at)))?.id ?? 'duplicate';
    const e = await activeElection();
    if (!e) return 'no active election';
    if (job.name === 'check') return (await runEscalationCheck(e)).length;
    if (job.name === 'stalled') return runStalledCheck(e);
  },
  buddy: async (job) => {
    if (job.name === 'match') return matchRider(job.data.riderId);
    if (job.name === 'rematch') return rematchWaitingRiders();
    if (job.name === 'reminders') return sendChecklistReminders();
    if (job.name === 'assist-notice') return (await notifyAssist(job.data.assistId))?.id ?? null;
  },
  reports: async (job) => {
    const e = await activeElection();
    if (job.name === 'compute') return e ? computeAllCards(e) : 'no active election';
    if (job.name === 'compute-tick') return e && isElectionDay(e) ? computeAllCards(e) : 'not election day';
    if (job.name === 'retention') return purgeExpiredEventData();
  },
  inbound: async (job) => processInbound(job.data),
};

async function registerSchedules() {
  const tz = 'Africa/Lagos';
  await queue('risk').upsertJobScheduler('nightly-risk', { pattern: '0 2 * * *', tz }, { name: 'score-all', data: { scheduled: true } });
  await queue('risk').upsertJobScheduler('briefings-tick', { pattern: '5 * * * *', tz }, { name: 'briefings-tick' });
  await queue('escalation').upsertJobScheduler('escalation-check', { every: 60_000 }, { name: 'check' });
  await queue('escalation').upsertJobScheduler('stalled-check', { every: 15 * 60_000 }, { name: 'stalled' });
  await queue('buddy').upsertJobScheduler('checklist-reminders', { pattern: '0 9 * * *', tz }, { name: 'reminders' });
  await queue('buddy').upsertJobScheduler('rematch', { pattern: '0 */6 * * *', tz }, { name: 'rematch' });
  await queue('reports').upsertJobScheduler('report-tick', { every: 10 * 60_000 }, { name: 'compute-tick' });
  await queue('reports').upsertJobScheduler('retention', { pattern: '30 3 * * *', tz }, { name: 'retention' });
}

const workers = (Object.keys(processors) as QueueName[]).map(
  (name) =>
    new Worker(name, processors[name], {
      connection: bullConnection(),
      prefix: bullPrefix,
      concurrency: name === 'nudges' ? env.NUDGE_CONCURRENCY : name === 'inbound' ? 5 : 2,
      // WhatsApp Cloud API: 80 msg/s per number by default, up to 1,000 once Meta raises the tier.
      // The limit is shared by every worker process (BullMQ keeps it in Redis).
      limiter: name === 'nudges' ? { max: env.NUDGE_RATE_PER_SEC, duration: 1000 } : undefined,
    }),
);
for (const w of workers) {
  w.on('failed', (job, err) => {
    logger.error({ queue: w.name, job: job?.name, attempts: job?.attemptsMade, err: err.message }, 'job failed');
    captureException(err, { queue: w.name, job: job?.name });
  });
}

if (env.RUN_SCHEDULERS) await registerSchedules();
logger.info({ queues: workers.map((w) => w.name) }, 'Waka Go worker started');

/** Stop processing (used by the API when EMBEDDED_WORKER=true). */
export async function stopWorkers() {
  await Promise.all(workers.map((w) => w.close()));
}

async function shutdown() {
  await stopWorkers();
  await closeQueues();
  await prisma.$disconnect();
  redis.disconnect();
  await flushSentry();
  process.exit(0);
}
if (!env.EMBEDDED_WORKER) {
  // standalone worker process; when embedded, the API's shutdown handler stops us
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
