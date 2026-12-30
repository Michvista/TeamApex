/**
 * Background worker: processes all BullMQ queues and runs the periodic
 * schedules (in process, see lib/schedule.ts). Run alongside the API (`npm run start:worker`).
 */
import { Worker, type Job } from 'bullmq';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { bullConnection, bullPrefix, redis } from './lib/redis.js';
import { startSchedules, type Schedule } from './lib/schedule.js';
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

/** Run a processor directly, outside BullMQ, for the periodic jobs. */
const direct = (q: QueueName, name: string, data: Record<string, unknown> = {}) => () => processors[q]({ name, data } as Job);

const SCHEDULES: Schedule[] = [
  { id: 'nightly-risk', cron: '0 2 * * *', run: direct('risk', 'score-all', { scheduled: true }) },
  { id: 'briefings-tick', cron: '5 * * * *', run: direct('risk', 'briefings-tick'), whenActive: true },
  { id: 'escalation-check', everyMs: 60_000, run: direct('escalation', 'check'), whenActive: true },
  { id: 'stalled-check', everyMs: 15 * 60_000, run: direct('escalation', 'stalled'), whenActive: true },
  { id: 'checklist-reminders', cron: '0 9 * * *', run: direct('buddy', 'reminders') },
  { id: 'rematch', cron: '0 */6 * * *', run: direct('buddy', 'rematch') },
  { id: 'report-tick', everyMs: 10 * 60_000, run: direct('reports', 'compute-tick'), whenActive: true },
  { id: 'retention', cron: '30 3 * * *', run: direct('reports', 'retention') },
];

/** Remove the BullMQ job schedulers that older versions registered, so they stop firing. */
async function removeOldBullSchedulers() {
  const old: [QueueName, string][] = [
    ['risk', 'nightly-risk'], ['risk', 'briefings-tick'], ['escalation', 'escalation-check'], ['escalation', 'stalled-check'],
    ['buddy', 'checklist-reminders'], ['buddy', 'rematch'], ['reports', 'report-tick'], ['reports', 'retention'],
  ];
  for (const [q, id] of old) await queue(q).removeJobScheduler(id).catch(() => undefined);
}

const workers = (Object.keys(processors) as QueueName[]).map(
  (name) =>
    new Worker(name, processors[name], {
      connection: bullConnection(),
      prefix: bullPrefix,
      drainDelay: env.WORKER_DRAIN_DELAY_S,
      stalledInterval: env.WORKER_STALLED_INTERVAL_MS,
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

let stopSchedules = () => {};
if (env.RUN_SCHEDULERS) {
  stopSchedules = startSchedules(SCHEDULES);
  removeOldBullSchedulers().catch((err: Error) => logger.warn({ err: err.message }, 'could not remove old schedulers'));
}
logger.info({ queues: workers.map((w) => w.name) }, 'Waka Go worker started');

/** Stop processing (used by the API when EMBEDDED_WORKER=true). */
export async function stopWorkers() {
  stopSchedules();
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
