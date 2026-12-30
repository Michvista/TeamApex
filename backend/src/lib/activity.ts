/**
 * Idle mode, for free metered databases (Neon's free plan: 100 compute-hours a month; the database
 * only sleeps after 5 minutes with no queries).
 *
 * An always-on host (Azure App Service with Always On and a health check) would otherwise query the
 * database every minute forever. After IDLE_AFTER_MIN minutes with no real API or webhook traffic,
 * /health stops touching the database and Redis, and the frequent background checks pause. The next
 * real request wakes everything again. IDLE_AFTER_MIN=0 turns idle mode off (use that for a real
 * election, where escalation checks must run whether or not anyone is using the app).
 */
import type { Request } from 'express';
import { env } from '../config/env.js';

let lastActivity = Date.now(); // count start-up as activity, so a fresh deploy checks itself

export function markActivity(now = Date.now()) {
  lastActivity = now;
}

export function isIdle(now = Date.now()): boolean {
  return env.IDLE_AFTER_MIN > 0 && now - lastActivity > env.IDLE_AFTER_MIN * 60_000;
}

/** Requests that count as someone using the app: API and webhooks, not health checks or warm-ups. */
export function countsAsActivity(req: Pick<Request, 'path' | 'method'>): boolean {
  if (req.method === 'OPTIONS' || req.method === 'HEAD') return false;
  return req.path.startsWith('/v1/') || req.path.startsWith('/webhooks/');
}
