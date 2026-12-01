import { Redis } from 'ioredis';
import { env } from '../config/env.js';

/** Shared connection for cache / OTP / dedup. BullMQ creates its own. */
export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false });

export function bullConnection() {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
}
