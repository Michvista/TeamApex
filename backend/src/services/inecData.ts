/**
 * Real INEC geography: every ward and polling unit in Nigeria with its INEC
 * code, name and GPS location, from data/inec/polling-units.csv.gz.
 * See data/inec/SOURCES.md for where it comes from and how it was checked.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { prisma } from '../lib/prisma.js';

export const INEC_DATA_FILE = fileURLToPath(new URL('../../data/inec/polling-units.csv.gz', import.meta.url));

export interface InecUnit {
  puCode: string; // SS-LL-WW-PPP
  wardCode: string; // SS-LL-WW
  state: string;
  lga: string;
  ward: string;
  name: string;
  lat: number | null;
  lng: number | null;
}

export interface InecFilter {
  state?: string;
  lga?: string[];
  wardCodes?: string[];
}

/** Minimal CSV line parser (quoted fields with "" escapes). */
function parseLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function readInecUnits(filter: InecFilter = {}, file = INEC_DATA_FILE): InecUnit[] {
  const lines = gunzipSync(readFileSync(file)).toString('utf8').split('\n');
  const lgas = filter.lga?.map(norm);
  const wards = filter.wardCodes ? new Set(filter.wardCodes) : null;
  const out: InecUnit[] = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const [puCode, state, lga, ward, name, lat, lng] = parseLine(line) as [string, string, string, string, string, string, string];
    if (filter.state && norm(state) !== norm(filter.state)) continue;
    if (lgas && !lgas.includes(norm(lga))) continue;
    const wardCode = puCode.slice(0, 8);
    if (wards && !wards.has(wardCode)) continue;
    out.push({ puCode, wardCode, state, lga, ward, name, lat: lat ? Number(lat) : null, lng: lng ? Number(lng) : null });
  }
  return out;
}

/**
 * Upsert wards and polling units. Only geography is written: names, codes and
 * coordinates. Ward statistics and unit risk history are left untouched
 * (they come from INEC/CSO figures via the admin API).
 */
export async function importInecUnits(units: InecUnit[]) {
  const wards = new Map<string, InecUnit>();
  for (const u of units) if (!wards.has(u.wardCode)) wards.set(u.wardCode, u);
  for (const w of wards.values()) {
    await prisma.ward.upsert({
      where: { inecWardCode: w.wardCode },
      create: { inecWardCode: w.wardCode, name: w.ward, lga: w.lga, state: w.state },
      update: { name: w.ward, lga: w.lga, state: w.state },
    });
  }
  const ids = new Map((await prisma.ward.findMany({ where: { inecWardCode: { in: [...wards.keys()] } }, select: { id: true, inecWardCode: true } })).map((w) => [w.inecWardCode, w.id]));

  for (let i = 0; i < units.length; i += 1000) {
    const chunk = units.slice(i, i + 1000);
    await prisma.$executeRaw`
      INSERT INTO "PollingUnit" ("id", "inecPuCode", "puDigits", "wardId", "name", "address", "lat", "lng")
      SELECT gen_random_uuid()::text, c, regexp_replace(c, '[^0-9]', '', 'g'), w, n, a, la, ln
      FROM unnest(
        ${chunk.map((u) => u.puCode)}::text[], ${chunk.map((u) => ids.get(u.wardCode)!)}::text[],
        ${chunk.map((u) => u.name)}::text[], ${chunk.map((u) => `${u.ward}, ${u.lga} LGA, ${u.state}`)}::text[],
        ${chunk.map((u) => u.lat)}::float8[], ${chunk.map((u) => u.lng)}::float8[]
      ) AS t(c, w, n, a, la, ln)
      ON CONFLICT ("inecPuCode") DO UPDATE SET
        "name" = EXCLUDED."name", "address" = EXCLUDED."address", "wardId" = EXCLUDED."wardId",
        "lat" = COALESCE(EXCLUDED."lat", "PollingUnit"."lat"), "lng" = COALESCE(EXCLUDED."lng", "PollingUnit"."lng"),
        "puDigits" = EXCLUDED."puDigits"`;
  }
  return { wards: wards.size, units: units.length, wardIds: [...ids.values()] };
}
