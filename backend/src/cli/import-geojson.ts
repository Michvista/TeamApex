/**
 * Load ward boundaries for the Gap Map from a GeoJSON FeatureCollection
 * (e.g. the INEC / GRID3 ward boundary file).
 *
 *   npm run import:boundaries -- --file wards.geojson --code-prop ward_code
 *   npm run import:boundaries -- --file wards.geojson --code-prop ward_code --create \
 *       --name-prop ward_name --lga-prop lga_name --state-prop state_name
 *
 * Matches features to wards by INEC ward code. With --create, unknown wards
 * are created from the name / LGA / state properties. Geometry is stored as-is
 * (Polygon or MultiPolygon, WGS84).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { prisma } from '../lib/prisma.js';
import { recomputeWardReadiness } from '../services/wards.js';

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    'code-prop': { type: 'string', default: 'inec_ward_code' },
    'name-prop': { type: 'string', default: 'name' },
    'lga-prop': { type: 'string', default: 'lga' },
    'state-prop': { type: 'string', default: 'state' },
    create: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

interface Feature {
  type: 'Feature';
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

async function main() {
  if (!values.file) throw new Error('--file is required');
  const fc = JSON.parse(readFileSync(values.file, 'utf8')) as { type: string; features?: Feature[] };
  if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new Error('Expected a GeoJSON FeatureCollection');

  const stats = { updated: 0, created: 0, skippedNoCode: 0, skippedNoGeometry: 0, unknown: [] as string[] };
  for (const f of fc.features) {
    const p = f.properties ?? {};
    const code = String(p[values['code-prop']!] ?? '').trim();
    if (!code) {
      stats.skippedNoCode++;
      continue;
    }
    if (!f.geometry || !['Polygon', 'MultiPolygon'].includes(f.geometry.type)) {
      stats.skippedNoGeometry++;
      continue;
    }
    const existing = await prisma.ward.findUnique({ where: { inecWardCode: code } });
    if (existing) {
      if (!values['dry-run']) await prisma.ward.update({ where: { id: existing.id }, data: { boundary: f.geometry as object } });
      stats.updated++;
    } else if (values.create) {
      const name = String(p[values['name-prop']!] ?? code);
      const lga = String(p[values['lga-prop']!] ?? '');
      const state = String(p[values['state-prop']!] ?? '');
      if (!lga || !state) {
        stats.unknown.push(code);
        continue;
      }
      if (!values['dry-run']) {
        const w = await prisma.ward.create({ data: { inecWardCode: code, name, lga, state, boundary: f.geometry as object } });
        await recomputeWardReadiness(w.id);
      }
      stats.created++;
    } else {
      stats.unknown.push(code);
    }
  }
  console.log(`${values['dry-run'] ? '[dry run] ' : ''}updated ${stats.updated}, created ${stats.created}, no code ${stats.skippedNoCode}, no polygon ${stats.skippedNoGeometry}, unmatched ${stats.unknown.length}`);
  if (stats.unknown.length) console.log('Unmatched ward codes (first 20):', stats.unknown.slice(0, 20).join(', '), values.create ? '' : '(use --create to add them)');
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
