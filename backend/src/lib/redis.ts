import { Redis, type RedisOptions } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from './logger.js';

/** Log Redis errors (at most once a minute per connection) instead of crashing on an unhandled 'error' event. */
function watch(r: Redis, name: string): Redis {
  let last = 0;
  r.on('error', (err) => {
    if (Date.now() - last < 60_000) return;
    last = Date.now();
    logger.error({ redis: name, err: err.message }, 'redis error');
  });
  return r;
}

/** TLS settings for rediss:// URLs on managed providers that use their own CA. */
function tlsOptions(): Pick<RedisOptions, 'tls'> {
  if (!env.REDIS_URL.startsWith('rediss://')) return {};
  if (env.REDIS_TLS_CA) return { tls: { ca: env.REDIS_TLS_CA.replace(/\\n/g, '\n') } };
  if (env.REDIS_TLS_INSECURE) return { tls: { rejectUnauthorized: false } };
  return {};
}

/** Shared connection for cache / OTP / dedup. BullMQ creates its own. */
export const redis = watch(new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false, keyPrefix: env.REDIS_PREFIX, ...tlsOptions() }), 'shared');

/** BullMQ key prefix (BullMQ refuses ioredis keyPrefix, so it gets its own). */
export const bullPrefix = env.REDIS_PREFIX ? `${env.REDIS_PREFIX}bull` : 'bull';

export function bullConnection() {
  return watch(new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, ...tlsOptions() }), 'bullmq');
}
