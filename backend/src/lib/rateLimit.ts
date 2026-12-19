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
    store: env.RATE_LIMIT_STORE === 'memory' ? undefined : redisStore(name),
    skip: isCacheRefresh,
    passOnStoreError: true, // if Redis is down, let requests through rather than fail every one
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests. Slow down.' } }),
    ...extra,
  });
}

function redisStore(name: string) {
  const store = new RedisStore({
    prefix: `rl:${name}:`,
    sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
  });
  // The store loads its Lua scripts as soon as it is built. If Redis refuses (down, or over a plan's
  // request limit) that promise rejects with nobody listening, which would crash the process.
  // The store reloads them on the next request anyway.
  const s = store as unknown as { incrementScriptSha?: Promise<unknown>; getScriptSha?: Promise<unknown> };
  s.incrementScriptSha?.catch(() => undefined);
  s.getScriptSha?.catch(() => undefined);
  return store;
}
