/**
 * Hourly counters of LLM outcomes. A silent fallback (e.g. a retired model id
 * returning 404) shows up here and raises an alert instead of going unnoticed.
 */
import { logger } from './logger.js';
import { redis } from './redis.js';
import { captureMessage } from './sentry.js';

export type LlmOutcome = 'gemini_ok' | 'gemini_fail' | 'groq_ok' | 'groq_fail' | 'rejected' | 'cache_hit';

const bucket = (d = new Date()) => d.toISOString().slice(0, 13); // YYYY-MM-DDTHH
const MIN_ATTEMPTS = 20;
const FAIL_RATE_ALERT = 0.5;

export async function recordLlm(outcome: LlmOutcome) {
  const key = `llm:${bucket()}`;
  await redis.multi().hincrby(key, outcome, 1).expire(key, 3 * 86400).exec();
  if (outcome === 'gemini_fail' || outcome === 'groq_fail') await maybeAlert();
}

async function maybeAlert() {
  const h = await getLlmHealth();
  const primaryAttempts = h.gemini_ok + h.gemini_fail;
  if (primaryAttempts < MIN_ATTEMPTS || h.geminiFailRate < FAIL_RATE_ALERT) return;
  const first = await redis.set(`llm:alerted:${bucket()}`, '1', 'EX', 3600, 'NX');
  if (first !== 'OK') return;
  const msg = `LLM fallback spike: Gemini failing ${Math.round(h.geminiFailRate * 100)}% of ${primaryAttempts} calls this hour. Check GEMINI_MODEL and the API key.`;
  logger.error(h, msg);
  captureMessage(msg, h);
}

export async function getLlmHealth(d = new Date()) {
  const raw = await redis.hgetall(`llm:${bucket(d)}`);
  const n = (k: LlmOutcome) => Number(raw[k] ?? 0);
  const g = n('gemini_ok') + n('gemini_fail');
  return {
    hour: bucket(d),
    gemini_ok: n('gemini_ok'),
    gemini_fail: n('gemini_fail'),
    groq_ok: n('groq_ok'),
    groq_fail: n('groq_fail'),
    rejected: n('rejected'),
    cache_hit: n('cache_hit'),
    geminiFailRate: g ? n('gemini_fail') / g : 0,
  };
}
