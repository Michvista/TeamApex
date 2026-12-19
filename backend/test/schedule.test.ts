import { describe, expect, it } from 'vitest';
import { cronMatches } from '../src/lib/schedule.js';

describe('cronMatches (Lagos time, UTC+1)', () => {
  it('matches a daily time in Lagos, not UTC', () => {
    expect(cronMatches('0 2 * * *', new Date('2027-01-10T01:00:00Z'))).toBe(true); // 02:00 WAT
    expect(cronMatches('0 2 * * *', new Date('2027-01-10T02:00:00Z'))).toBe(false);
  });
  it('supports steps and lists', () => {
    expect(cronMatches('0 */6 * * *', new Date('2027-01-10T05:00:00Z'))).toBe(true); // 06:00 WAT
    expect(cronMatches('0 */6 * * *', new Date('2027-01-10T06:00:00Z'))).toBe(false);
    expect(cronMatches('5,35 * * * *', new Date('2027-01-10T06:35:00Z'))).toBe(true);
  });
  it('rolls the day over at Lagos midnight', () => {
    // 23:30 UTC on Sunday is 00:30 WAT on Monday (day-of-week 1)
    expect(cronMatches('30 0 * * 1', new Date('2027-01-10T23:30:00Z'))).toBe(true);
  });
});
