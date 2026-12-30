/**
 * In-process scheduler for the periodic jobs (escalation check, briefings, report cards, retention).
 *
 * These used to be BullMQ job schedulers. While a scheduled job is waiting, BullMQ wakes every
 * 10 seconds per queue, which is about a million Redis commands a month for an idle worker:
 * more than a free metered Redis (Upstash: 500,000 a month) allows. A timer here costs no Redis
 * at all; only the work it triggers (e.g. messages to send) goes through the queues.
 *
 * Each schedule runs at most once at a time. A run that fails is logged and simply runs again
 * at its next slot. Run it in one process per deployment (RUN_SCHEDULERS).
 */
import { isIdle } from './activity.js';
import { logger } from './logger.js';

export interface Schedule {
  id: string;
  /** Run every N milliseconds... */
  everyMs?: number;
  /** ...or on a 5-field cron pattern in Lagos time (supports *, numbers, lists and *\/n). */
  cron?: string;
  run: () => Promise<unknown>;
  /** Skip while the app is idle (lib/activity.ts), so the database can sleep. */
  whenActive?: boolean;
}

const LAGOS_OFFSET_MS = 60 * 60 * 1000; // WAT, UTC+1, no daylight saving

function fieldMatches(field: string, value: number): boolean {
  return field.split(',').some((part) => {
    if (part === '*') return true;
    const step = part.match(/^\*\/(\d+)$/);
    if (step) return value % Number(step[1]) === 0;
    return Number(part) === value;
  });
}

/** True when `cron` (minute hour day-of-month month day-of-week) matches `at` in Lagos time. */
export function cronMatches(cron: string, at: Date): boolean {
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  const t = new Date(at.getTime() + LAGOS_OFFSET_MS);
  return (
    fieldMatches(min, t.getUTCMinutes()) &&
    fieldMatches(hour, t.getUTCHours()) &&
    fieldMatches(dom, t.getUTCDate()) &&
    fieldMatches(mon, t.getUTCMonth() + 1) &&
    fieldMatches(dow, t.getUTCDay())
  );
}

export function startSchedules(schedules: Schedule[]): () => void {
  const running = new Set<string>();
  const timers: NodeJS.Timeout[] = [];

  const fire = (s: Schedule) => {
    if (running.has(s.id)) return; // previous run still going
    if (s.whenActive && isIdle()) return;
    running.add(s.id);
    s.run()
      .then((result) => logger.debug({ schedule: s.id, result }, 'schedule ran'))
      .catch((err: Error) => logger.error({ schedule: s.id, err: err.message }, 'schedule failed'))
      .finally(() => running.delete(s.id));
  };

  for (const s of schedules) if (s.everyMs) timers.push(setInterval(() => fire(s), s.everyMs).unref());

  const cronJobs = schedules.filter((s) => s.cron);
  if (cronJobs.length) {
    // Check once a minute, a second after the minute starts.
    const tick = () => {
      const now = new Date();
      for (const s of cronJobs) if (cronMatches(s.cron!, now)) fire(s);
    };
    const first = setTimeout(() => {
      tick();
      timers.push(setInterval(tick, 60_000).unref());
    }, 61_000 - (Date.now() % 60_000));
    first.unref();
    timers.push(first);
  }

  return () => timers.forEach((t) => clearInterval(t));
}
