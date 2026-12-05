import * as Sentry from '@sentry/node';
import { env } from '../config/env.js';

let enabled = false;

export function initSentry(service: 'api' | 'worker') {
  if (!env.SENTRY_DSN || enabled) return;
  Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, initialScope: { tags: { service } }, sendDefaultPii: false });
  enabled = true;
}

export function captureException(err: unknown, context?: Record<string, unknown>) {
  if (enabled) Sentry.captureException(err, context ? { extra: context } : undefined);
}

export function captureMessage(msg: string, context?: Record<string, unknown>) {
  if (enabled) Sentry.captureMessage(msg, { level: 'warning', extra: context });
}

export async function flushSentry() {
  if (enabled) await Sentry.flush(2000);
}
