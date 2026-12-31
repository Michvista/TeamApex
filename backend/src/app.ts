import { countsAsActivity, isIdle, markActivity } from './lib/activity.js';
import { isCacheRefresh } from './lib/microCache.js';
import { existsSync } from 'node:fs';
import compression from 'compression';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { fileURLToPath } from 'node:url';
import { Prisma } from '@prisma/client';
import { corsOrigins, env } from './config/env.js';
import { attachPrincipal } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { limiter } from './lib/rateLimit.js';
import { captureException } from './lib/sentry.js';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { buddyRouter } from './routes/buddies.js';
import { publicRouter } from './routes/public.js';
import { trackerRouter } from './routes/tracker.js';
import { webhookRouter } from './routes/webhooks.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      // the web app (when served from here) shows OpenStreetMap tiles and registers a service worker
      // connect-src: the offline service worker fetches map tiles itself, so it needs the tile host too
      contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'data:', 'blob:', 'https:'], workerSrc: ["'self'", 'blob:'], connectSrc: ["'self'", 'https://tile.openstreetmap.org'] } },
    }),
  );
  // gzip/brotli: the web app and JSON shrink to about a third, which matters most on 2G
  app.use(compression({ threshold: 1024 }));
  app.use(cors({ origin: corsOrigins, credentials: false }));
  app.use(
    express.json({
      limit: '2mb',
      // keep the raw body for WhatsApp signature verification
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: false })); // Africa's Talking posts form-encoded
  if (env.NODE_ENV !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));
  app.use(attachPrincipal);
  app.use((req, _res, next) => {
    if (countsAsActivity(req) && !isCacheRefresh(req)) markActivity();
    next();
  });
  // global per-IP ceiling across all instances; webhooks are excluded (providers burst, and are authenticated)
  app.use('/v1', limiter('api', 60_000, env.API_RATE_LIMIT_PER_MIN));

  app.get('/health', async (req, res) => {
    // While idle, answer without touching the database or Redis so they can sleep (?deep=1 checks anyway).
    if (isIdle() && req.query.deep === undefined) return void res.json({ ok: true, idle: true });
    const [db, cache] = await Promise.allSettled([prisma.$queryRaw`SELECT 1`, redis.ping()]);
    const ok = db.status === 'fulfilled' && cache.status === 'fulfilled';
    res.status(ok ? 200 : 503).json({ ok, db: db.status === 'fulfilled', redis: cache.status === 'fulfilled' });
  });

  const v1 = express.Router();
  v1.use('/auth', authRouter);
  v1.use('/buddies', buddyRouter);
  v1.use('/tracker', trackerRouter);
  v1.use('/admin', adminRouter);
  v1.use('/', publicRouter);
  app.use('/v1', v1);
  app.use('/webhooks', webhookRouter);

  // Generated audio guides (npm run audio:yarngpt). Public content, cacheable.
  app.use('/audio', express.static(fileURLToPath(new URL('../public/audio', import.meta.url)), { maxAge: '7d', index: false }));

  // The built web app (frontend/dist copied to public/web), with client-side routes falling back to index.html.
  const webDir = fileURLToPath(new URL('../public/web', import.meta.url));
  const serveWeb = env.SERVE_WEB && existsSync(webDir);
  if (serveWeb) {
    app.use(express.static(webDir, { index: 'index.html', maxAge: '1h', setHeaders: (res, path) => {
      if (path.endsWith('sw.js') || path.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else if (path.includes('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // content-hashed file names
    } }));
    app.get(/^\/(?!v1\/|webhooks\/|audio\/|handoff\/|health$).*/, (req, res, next) => (req.accepts('html') ? res.sendFile(`${webDir}/index.html`) : next()));
  }

  // Developer handoff page for the frontend team. It lists demo logins, so it is only served off production.
  if (env.NODE_ENV !== 'production' || env.DEPLOY_ENV === 'staging') {
    app.use('/handoff', express.static(fileURLToPath(new URL('../public/handoff', import.meta.url))));
    if (!serveWeb) app.get('/', (_req, res) => res.redirect('/handoff/'));
  }

  app.use((_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2025') return res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
      if (err.code === 'P2002') return res.status(409).json({ error: { code: 'conflict', message: 'Already exists' } });
    }
    if (err instanceof SyntaxError && 'body' in (err as object)) {
      return res.status(400).json({ error: { code: 'bad_request', message: 'Malformed JSON' } });
    }
    logger.error({ err }, 'unhandled error');
    captureException(err);
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong' } });
  });

  return app;
}
