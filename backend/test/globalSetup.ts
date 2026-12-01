import { execSync } from 'node:child_process';
import { Redis } from 'ioredis';

/** Apply migrations + re-seed (the seed truncates its tables) in the TEST database before the suite. */
export default async function setup() {
  const env = {
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/wakago_test',
    PHONE_HASH_PEPPER: 'test-pepper',
    PHONE_ENC_KEY: '1'.repeat(64),
    JWT_SECRET: 'test-secret-test-secret-test',
    DEMO_ELECTION_DATE: '2027-02-20',
  };
  execSync('npx prisma migrate deploy', { env, stdio: 'ignore' });
  execSync('npx tsx prisma/seed.ts', { env, stdio: 'ignore' });
  const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15');
  await redis.flushdb();
  redis.disconnect();
}
