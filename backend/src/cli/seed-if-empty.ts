/** Used by the container start script when SEED_DEMO=true: seeds the demo only into an empty database. */
import { prisma } from '../lib/prisma.js';
import { seedDemo } from '../services/demoSeed.js';

seedDemo({ reset: false })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
