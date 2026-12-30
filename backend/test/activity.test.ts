import { describe, expect, it } from 'vitest';
import { countsAsActivity, isIdle, markActivity } from '../src/lib/activity.js';

describe('idle mode', () => {
  it('goes idle 30 minutes after the last real request', () => {
    const t = Date.now();
    markActivity(t);
    expect(isIdle(t + 29 * 60_000)).toBe(false);
    expect(isIdle(t + 31 * 60_000)).toBe(true);
  });
  it('counts API and webhook traffic, not health checks or page loads', () => {
    expect(countsAsActivity({ path: '/v1/wards', method: 'GET' })).toBe(true);
    expect(countsAsActivity({ path: '/webhooks/twilio/whatsapp', method: 'POST' })).toBe(true);
    expect(countsAsActivity({ path: '/health', method: 'GET' })).toBe(false);
    expect(countsAsActivity({ path: '/', method: 'GET' })).toBe(false);
    expect(countsAsActivity({ path: '/v1/wards', method: 'OPTIONS' })).toBe(false);
  });
});
