import { env } from '../config/env.js';
import { fetchWithTimeout } from '../lib/http.js';
import { logger } from '../lib/logger.js';

export interface Coord {
  lat: number;
  lng: number;
}

/** ~11 km grid: units in the same cell share one forecast. */
export const gridKey = (c: Coord) => `${(Math.round(c.lat * 10) / 10).toFixed(1)},${(Math.round(c.lng * 10) / 10).toFixed(1)}`;

const BATCH = 100; // Open-Meteo accepts comma-separated coordinate lists

/**
 * Flood risk 0..1 per grid cell for the election date, fetched in batches
 * (one request per 100 cells instead of one per polling unit).
 * Returns a map gridKey -> risk; cells that failed are absent.
 */
export async function floodRiskForCells(coords: Coord[], date: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!env.WEATHER_ENABLED) return out;
  const cells = [...new Set(coords.map(gridKey))];
  const day = date.toISOString().slice(0, 10);
  for (let i = 0; i < cells.length; i += BATCH) {
    const chunk = cells.slice(i, i + BATCH);
    const lats = chunk.map((k) => k.split(',')[0]).join(',');
    const lngs = chunk.map((k) => k.split(',')[1]).join(',');
    const url = `${env.WEATHER_API_URL}?latitude=${lats}&longitude=${lngs}&daily=precipitation_sum,precipitation_probability_max&timezone=Africa%2FLagos&start_date=${day}&end_date=${day}`;
    try {
      const res = await fetchWithTimeout(url);
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      const list = (Array.isArray(json) ? json : [json]) as { daily?: { precipitation_sum?: number[]; precipitation_probability_max?: number[] } }[];
      list.forEach((loc, j) => {
        const mm = loc.daily?.precipitation_sum?.[0];
        if (mm != null) out.set(chunk[j]!, precipitationToFloodRisk(mm, loc.daily?.precipitation_probability_max?.[0] ?? 50));
      });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'weather fetch failed');
    }
  }
  return out;
}

/** 0mm => 0, 30mm+ heavy rain => ~1, scaled by probability. */
export function precipitationToFloodRisk(mm: number, probabilityPct: number): number {
  const intensity = Math.min(1, Math.max(0, mm / 30));
  return Math.round(intensity * (Math.min(100, Math.max(0, probabilityPct)) / 100) * 100) / 100;
}
