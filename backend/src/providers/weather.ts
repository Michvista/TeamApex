import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Flood risk 0..1 for a coordinate on a given date, from Open-Meteo's free
 * daily precipitation forecast (7-16 day horizon). Returns null if unavailable.
 */
export async function floodRiskFor(lat: number, lng: number, date: Date): Promise<number | null> {
  if (!env.WEATHER_ENABLED) return null;
  const day = date.toISOString().slice(0, 10);
  const url = `${env.WEATHER_API_URL}?latitude=${lat}&longitude=${lng}&daily=precipitation_sum,precipitation_probability_max&timezone=Africa%2FLagos&start_date=${day}&end_date=${day}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      daily?: { precipitation_sum?: number[]; precipitation_probability_max?: number[] };
    };
    const mm = json.daily?.precipitation_sum?.[0];
    const prob = json.daily?.precipitation_probability_max?.[0];
    if (mm == null) return null;
    return precipitationToFloodRisk(mm, prob ?? 50);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'weather fetch failed');
    return null;
  }
}

/** 0mm => 0, 30mm+ heavy rain => ~1, scaled by probability. */
export function precipitationToFloodRisk(mm: number, probabilityPct: number): number {
  const intensity = Math.min(1, Math.max(0, mm / 30));
  return Math.round(intensity * (Math.min(100, Math.max(0, probabilityPct)) / 100) * 100) / 100;
}
