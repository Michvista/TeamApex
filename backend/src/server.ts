import { env } from './config/env.js';
import { initSentry } from './lib/sentry.js';

initSentry('api');
import { createApp } from './app.js';
import { logger } from './lib/logger.js';
import { startMicroCacheWarmer } from './lib/microCache.js';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { closeQueues } from './queues/index.js';

const server = createApp().listen(env.PORT, () => {
  logger.info(`Waka Go API listening on :${env.PORT}`);
  startMicroCacheWarmer();
});

// small deploys run the queue worker in the same process
const worker = env.EMBEDDED_WORKER ? await import('./worker.js') : null;

async function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  server.close();
  await worker?.stopWorkers();
  await closeQueues();
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
