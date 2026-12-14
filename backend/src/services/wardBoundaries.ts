/**
 * Ward boundaries for the pilot LGAs: GRID3 NGA Operational Wards v4.0 (CC BY-SA 4.0), simplified and
 * keyed to INEC ward codes (data/boundaries/nnewi-wards.geojson, provenance in data/inec/SOURCES.md).
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

const FILE = fileURLToPath(new URL('../../data/boundaries/nnewi-wards.geojson', import.meta.url));

type Geometry = { type: string; coordinates: Prisma.InputJsonArray }
interface Feature { properties: { inec_ward_code: string }; geometry: Geometry }

let cache: Map<string, Feature['geometry']> | null = null;

/** INEC ward code -> GeoJSON geometry. Empty if the file is missing. */
export function wardBoundaries(): Map<string, Feature['geometry']> {
  if (cache) return cache;
  cache = new Map();
  if (!existsSync(FILE)) return cache;
  const fc = JSON.parse(readFileSync(FILE, 'utf8')) as { features: Feature[] };
  for (const f of fc.features) cache.set(f.properties.inec_ward_code, f.geometry);
  return cache;
}

/** Bring existing databases up to date: set each pilot ward's boundary from the file where it differs. */
export async function syncWardBoundaries(): Promise<number> {
  const map = wardBoundaries();
  if (!map.size) return 0;
  const wards = await prisma.ward.findMany({ where: { inecWardCode: { in: [...map.keys()] } }, select: { id: true, inecWardCode: true, boundary: true } });
  let changed = 0;
  for (const w of wards) {
    const g = map.get(w.inecWardCode)!;
    if (JSON.stringify(w.boundary) === JSON.stringify(g)) continue;
    await prisma.ward.update({ where: { id: w.id }, data: { boundary: g } });
    changed++;
  }
  return changed;
}
