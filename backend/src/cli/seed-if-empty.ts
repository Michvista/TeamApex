/**
 * Used by the container start script when SEED_DEMO=true.
 *  - Empty database: load the demo.
 *  - Staging only: if DEMO_ELECTION_DATE no longer matches the demo election, reset the demo data so every
 *    date (PVC deadline, checklist due dates, election-day taps) follows the new date. This wipes staging
 *    sign-ups, by design. Production never resets.
 */
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { DEMO_ELECTION_DATE, seedDemo } from '../services/demoSeed.js';

async function main() {
  const active = await prisma.election.findFirst({ where: { isActive: true }, select: { date: true, name: true } });
  const wanted = new Date(DEMO_ELECTION_DATE).toISOString().slice(0, 10);
  const current = active?.date.toISOString().slice(0, 10);
  const isDemo = !active || active.name.includes('(demo)');
  if (env.DEPLOY_ENV === 'staging' && isDemo && current && current !== wanted && process.env.DEMO_ELECTION_DATE) {
    console.log(`Demo election date changed (${current} -> ${wanted}): resetting staging demo data.`);
    await seedDemo({ reset: true });
    return;
  }
  await seedDemo({ reset: false });
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
