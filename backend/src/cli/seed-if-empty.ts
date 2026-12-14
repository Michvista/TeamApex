/**
 * Used by the container start script when SEED_DEMO=true.
 *  - Empty database: load the demo.
 *  - Staging only: if DEMO_ELECTION_DATE or DEMO_ELECTION_NAME no longer matches the demo election, reset the demo data so every
 *    date (PVC deadline, checklist due dates, election-day taps) follows the new date. This wipes staging
 *    sign-ups, by design. Production never resets.
 */
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { DEMO_ELECTION_DATE, DEMO_ELECTION_NAME, seedDemo } from '../services/demoSeed.js';
import { syncWardBoundaries } from '../services/wardBoundaries.js';
import { recomputeWardRisk } from '../services/wards.js';

async function main() {
  const active = await prisma.election.findFirst({ where: { isActive: true }, select: { date: true, name: true } });
  const wanted = new Date(DEMO_ELECTION_DATE).toISOString().slice(0, 10);
  const current = active?.date.toISOString().slice(0, 10);
  const isDemo = !active || active.name.includes('(demo)');
  const dateChanged = current !== wanted && !!process.env.DEMO_ELECTION_DATE;
  const seedChanged = active?.name !== DEMO_ELECTION_NAME;
  if (env.DEPLOY_ENV === 'staging' && isDemo && current && (dateChanged || seedChanged)) {
    console.log(`Demo seed changed (${active?.name} ${current} -> ${DEMO_ELECTION_NAME} ${wanted}): resetting staging demo data.`);
    await seedDemo({ reset: true });
  } else {
    await seedDemo({ reset: false });
  }
  const updated = await syncWardBoundaries();
  if (updated) console.log(`Updated ${updated} ward boundaries from the GRID3 file.`);
  // ward risk is derived from unit risk; recompute so a change in how it is derived applies at once
  for (const w of await prisma.ward.findMany({ select: { id: true } })) await recomputeWardRisk(w.id);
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
