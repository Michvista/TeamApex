import { describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { env } from '../src/config/env.js';
import { invalidateMicroCache, microCache } from '../src/lib/microCache.js';

describe('public micro-cache', () => {
  it('serves repeat GETs from memory, and drops entries on invalidation', async () => {
    Object.assign(env, { PUBLIC_CACHE: true });
    let calls = 0;
    const app = express();
    app.use(microCache(() => 60_000));
    app.get('/v1/gapmap/wards/:code', (req, res) => { calls++; res.json({ code: req.params.code, calls }); });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const a = await (await fetch(`${base}/v1/gapmap/wards/04-15-13`)).json();
      const r2 = await fetch(`${base}/v1/gapmap/wards/04-15-13`);
      expect(r2.headers.get('x-cache')).toBe('HIT');
      expect(await r2.json()).toEqual(a);
      expect(calls).toBe(1);
      const auth = await (await fetch(`${base}/v1/gapmap/wards/04-15-13`, { headers: { authorization: 'Bearer x' } })).json();
      expect(auth.calls).toBe(2); // requests with a token never use the cache
      invalidateMicroCache('04-15-13');
      expect((await (await fetch(`${base}/v1/gapmap/wards/04-15-13`)).json()).calls).toBe(3);
    } finally {
      server.close();
      Object.assign(env, { PUBLIC_CACHE: false });
    }
  });
});
