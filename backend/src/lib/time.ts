/** Nigeria is UTC+1 all year (WAT, no DST). */
export const WAT_OFFSET = '+01:00';

/** Combine an election date (YYYY-MM-DD or Date) with a local "HH:mm" into a UTC Date. */
export function atLocalTime(date: Date | string, hhmm: string): Date {
  const d = typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  if (!/^\d{2}:\d{2}$/.test(hhmm)) throw new Error(`Invalid time "${hhmm}"`);
  return new Date(`${d}T${hhmm}:00${WAT_OFFSET}`);
}

/** Local "h:mm am" for messages */
export function formatLocalTime(d: Date): string {
  return d.toLocaleTimeString('en-NG', { timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit' });
}

/** The current local hour (0-23) in Lagos */
export function localHour(d = new Date()): number {
  return Number(d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false }));
}

export const minutesBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60000;
