/**
 * BullMQ queue layer. The API only ENQUEUES; src/worker.ts runs processors.
 *
 *   nudges      deliver | sms-fallback          (rate limited for WhatsApp API)
 *   tracker     status-changed                  (fan-out to Buddies of a unit)
 *   risk        score-all | briefings           (nightly from T-7, T-48h + morning briefings)
 *   escalation  check | stalled                 (every minute on election day)
 *   buddy       match | reminders               (Rider matching, checklist reminders)
 *   reports     compute | retention             (Ward Report Card, 90-day purge)
 *   inbound     whatsapp                        (inbound WhatsApp messages, processed after the 200 ack)
 */
import { Queue, type JobsOptions } from 'bullmq';
import type { NudgeTrigger } from '@prisma/client';
import { bullConnection, bullPrefix } from '../lib/redis.js';
import type { NudgeFacts } from '../services/nudgeEngine.js';
import type { TemplateKey } from '../services/templates.js';

export const QUEUE_NAMES = ['nudges', 'tracker', 'risk', 'escalation', 'buddy', 'reports', 'inbound'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const defaults: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { count: 1000, age: 24 * 3600 },
  removeOnFail: { count: 5000 },
};

let queues: Partial<Record<QueueName, Queue>> = {};

export function queue(name: QueueName): Queue {
  if (!queues[name]) queues[name] = new Queue(name, { connection: bullConnection(), prefix: bullPrefix, defaultJobOptions: defaults });
  return queues[name]!;
}

export async function closeQueues() {
  await Promise.all(Object.values(queues).map((q) => q?.close()));
  queues = {};
}

// --- typed job payloads -------------------------------------------------------
export interface DeliverJob {
  buddyId: string;
  trigger: NudgeTrigger;
  templateKey: TemplateKey;
  unitId?: string | null;
  facts: NudgeFacts;
  /** WhatsApp quick replies to attach (checklist items) */
  buttons?: { id: string; title: string }[];
  /** Redis dedup key; job is skipped when already sent */
  dedupKey?: string;
  dedupTtlSeconds?: number;
}

export const enqueueNudge = (job: DeliverJob, opts?: JobsOptions) => queue('nudges').add('deliver', job, opts);

export const enqueueSmsFallback = (nudgeId: string, delayMs: number) =>
  queue('nudges').add('sms-fallback', { nudgeId }, { delay: delayMs, jobId: `fallback-${nudgeId}` });

export const enqueueStatusChanged = (unitId: string, status: string, timestamp: string) =>
  queue('tracker').add('status-changed', { unitId, status, timestamp });

export const enqueueMatch = (riderId: string) => queue('buddy').add('match', { riderId }, { jobId: `match-${riderId}-${Date.now()}` });

/** "Problem dey" tap: observers review it (one alert per unit per hour). */
export const enqueueProblem = (unitId: string, electionId: string, at: string) =>
  queue('escalation').add('problem', { unitId, electionId, at });

export const enqueueInbound = (message: unknown) => queue('inbound').add('whatsapp', message, { attempts: 5 });

export const enqueueAssistNotice = (assistId: string) => queue('buddy').add('assist-notice', { assistId }, { jobId: `assist-${assistId}` });
