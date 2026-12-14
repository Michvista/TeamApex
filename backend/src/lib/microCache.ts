/**
 * In-process cache for public, anonymous GET responses (PUBLIC_CACHE=true).
 *
 * For a deploy far from its database (Azure in Johannesburg, database in the US), each response
 * costs several cross-ocean round trips. Here, repeat requests are answered from memory, and pages
 * people looked at in the last 15 minutes are refreshed in the background, so visitors rarely wait on
 * the database. Single-process only: each instance keeps its own copy.
 */
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { logger } from './logger.js';

interface Entry { status: number; type?: string; body: Buffer; at: number; hit: number; ttl: number; refreshing: boolean }

const store = new Map<string, Entry>();
const MAX_ENTRIES = 500;
const KEEP_WARM_MS = 15 * 60_000;
const REFRESH_HEADER = 'x-microcache-refresh';

const isLoopback = (req: Request) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

/** A background refresh from this process (skips the cache read and the rate limiter). */
export const isCacheRefresh = (req: Request) => !!req.headers[REFRESH_HEADER] && isLoopback(req);

function refresh(key: string) {
  const e = store.get(key);
  if (!e || e.refreshing) return;
  e.refreshing = true;
  fetch(`http://127.0.0.1:${env.PORT}${key}`, { headers: { [REFRESH_HEADER]: '1' } })
    .catch((err: Error) => logger.warn({ key, err: err.message }, 'micro-cache refresh failed'))
    .finally(() => { const cur = store.get(key); if (cur) cur.refreshing = false; });
}

function capture(key: string, ttl: number, res: Response) {
  const send = res.send.bind(res);
  res.send = (body?: unknown) => {
    if (res.statusCode === 200 && body !== undefined) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const prev = store.get(key);
      if (!prev && store.size >= MAX_ENTRIES) store.delete(store.keys().next().value!);
      store.set(key, { status: 200, type: res.get('Content-Type'), body: buf, at: Date.now(), hit: prev?.hit ?? Date.now(), ttl, refreshing: false });
    }
    return send(body as never);
  };
}

/** ttlFor(path) gives how long (ms) a response counts as fresh; stale responses are served while refreshing. */
export function microCache(ttlFor: (path: string) => number) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!env.PUBLIC_CACHE || req.method !== 'GET' || req.headers.authorization) return next();
    const key = req.originalUrl;
    const ttl = ttlFor(req.path);
    if (isCacheRefresh(req)) { capture(key, ttl, res); return next(); }
    const e = store.get(key);
    if (!e) { capture(key, ttl, res); return next(); }
    e.hit = Date.now();
    const fresh = Date.now() - e.at < e.ttl;
    if (!fresh) refresh(key);
    res.status(e.status).set('X-Cache', fresh ? 'HIT' : 'STALE');
    if (e.type) res.type(e.type);
    res.end(e.body);
  };
}

/** Keep recently viewed pages fresh in the background. */
export function startMicroCacheWarmer() {
  if (!env.PUBLIC_CACHE) return;
  const t = setInterval(() => {
    const now = Date.now();
    for (const [key, e] of store) {
      if (now - e.hit > KEEP_WARM_MS) { store.delete(key); continue; }
      if (now - e.at >= e.ttl) refresh(key);
    }
  }, 2_000);
  t.unref();
}

/** Drop cached pages whose URL contains `fragment` (e.g. a ward code after a status tap). */
export function invalidateMicroCache(fragment: string) {
  for (const key of store.keys()) if (key.includes(fragment)) store.delete(key);
}
