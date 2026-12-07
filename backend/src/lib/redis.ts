import { Redis, type RedisOptions } from 'ioredis';
import { env } from '../config/env.js';

/** TLS settings for rediss:// URLs on managed providers that use their own CA. */
function tlsOptions(): Pick<RedisOptions, 'tls'> {
  if (!env.REDIS_URL.startsWith('rediss://')) return {};
  if (env.REDIS_TLS_CA) return { tls: { ca: env.REDIS_TLS_CA.replace(/\\n/g, '\n') } };
  if (env.REDIS_TLS_INSECURE) return { tls: { rejectUnauthorized: false } };
  return {};
}

/** Shared connection for cache / OTP / dedup. BullMQ creates its own. */
export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false, ...tlsOptions() });

export function bullConnection() {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, ...tlsOptions() });
}
