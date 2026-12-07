/** Local / test seed: wipes the database and loads the Nnewi demo (see src/services/demoSeed.ts). */
import { prisma } from '../src/lib/prisma.js';
import { seedDemo } from '../src/services/demoSeed.js';

seedDemo({ reset: true })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
