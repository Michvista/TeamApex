import rateLimit, { type Options } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { isCacheRefresh } from './microCache.js';
import { redis } from './redis.js';

/** Redis-backed limiter: limits hold across every API instance (RATE_LIMIT_STORE=memory: this process only). */
export function limiter(name: string, windowMs: number, limit: number, extra: Partial<Options> = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: env.RATE_LIMIT_STORE === 'memory' ? undefined : new RedisStore({
      prefix: `rl:${name}:`,
      sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
    }),
    skip: isCacheRefresh,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests. Slow down.' } }),
    ...extra,
  });
}
