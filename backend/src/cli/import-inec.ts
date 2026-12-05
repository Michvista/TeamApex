/**
 * Load real INEC wards and polling units (codes, names, GPS) into the database.
 *
 *   npm run import:inec -- --state Anambra
 *   npm run import:inec -- --state Anambra --lga "Nnewi South" --lga "Nnewi North"
 *   npm run import:inec -- --all            # all 177k units (takes a few minutes)
 *   npm run import:inec -- --state Lagos --dry-run
 *
 * Safe to re-run: existing wards and units are updated in place, and their
 * statistics, risk history, Buddies and taps are kept.
 */
import { parseArgs } from 'node:util';
import { prisma } from '../lib/prisma.js';
import { importInecUnits, readInecUnits } from '../services/inecData.js';
import { recomputeWardReadiness } from '../services/wards.js';

const { values } = parseArgs({
  options: {
    state: { type: 'string' },
    lga: { type: 'string', multiple: true },
    all: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

async function main() {
  if (!values.state && !values.all) throw new Error('Pass --state <name> (optionally --lga <name>...) or --all');
  const units = readInecUnits({ state: values.all ? undefined : values.state, lga: values.lga });
  if (!units.length) throw new Error('No polling units matched. Check the state / LGA spelling.');
  const wards = new Set(units.map((u) => u.wardCode)).size;
  const withGps = units.filter((u) => u.lat != null).length;
  console.log(`Matched ${units.length} polling units in ${wards} wards (${withGps} with GPS).`);
  if (values['dry-run']) return;
  const r = await importInecUnits(units);
  for (const id of r.wardIds) await recomputeWardReadiness(id);
  console.log(`Imported ${r.units} polling units in ${r.wards} wards.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
