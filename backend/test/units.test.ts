import { describe, expect, it } from 'vitest';
import { productionProblems } from '../src/config/env.js';
import { averageOpeningMinutes } from '../src/services/reportCard.js';
import { inServiceWindow } from '../src/services/messaging.js';
import { briefingRoundDue } from '../src/services/risk.js';
import { atLocalTime } from '../src/lib/time.js';
import type { Election } from '@prisma/client';

const election = {
  id: 'e',
  name: 'x',
  date: new Date('2027-02-20'),
  pollOpenTime: '08:30',
  escalationThreshold: '10:00',
  escalationOverrides: {},
  pvcCollectionDeadline: null,
  isActive: true,
  activatedAt: null,
  createdAt: new Date(),
} as Election;

describe('production guard', () => {
  const base = {
    NODE_ENV: 'production',
    DEV_MODE: false,
    PHONE_ENC_KEY: 'ab'.repeat(32),
    JWT_SECRET: 'x'.repeat(40),
    PHONE_HASH_PEPPER: 'y'.repeat(20),
    WHATSAPP_APP_SECRET: 's',
    WHATSAPP_VERIFY_TOKEN: 'custom',
    AT_WEBHOOK_TOKEN: 't'.repeat(30),
    DEPLOY_ENV: 'production',
  } as Parameters<typeof productionProblems>[0];

  it('accepts a safe production config', () => expect(productionProblems(base)).toEqual([]));

  it('allows unreviewed translations on staging only', () => {
    expect(productionProblems({ ...base, I18N_USE_DRAFTS: true }).join('\n')).toMatch(/I18N_USE_DRAFTS/);
    expect(productionProblems({ ...base, I18N_USE_DRAFTS: true, DEPLOY_ENV: 'staging' })).toEqual([]);
  });

  it('refuses dev mode, placeholder keys and missing webhook secrets', () => {
    const p = productionProblems({ ...base, DEV_MODE: true, PHONE_ENC_KEY: '0'.repeat(64), WHATSAPP_TOKEN: 'tok', WHATSAPP_APP_SECRET: undefined, AT_WEBHOOK_TOKEN: undefined, JWT_SECRET: 'dev-only-change-me-dev-only-change-me' });
    expect(p.join('\n')).toMatch(/DEV_MODE/);
    expect(p.join('\n')).toMatch(/PHONE_ENC_KEY/);
    expect(p.join('\n')).toMatch(/WHATSAPP_APP_SECRET/);
    expect(p.join('\n')).toMatch(/AT_WEBHOOK_TOKEN/);
    expect(p.join('\n')).toMatch(/JWT_SECRET/);
  });

  it('staging may use dev mode and run without WhatsApp, but never with weak secrets', () => {
    expect(productionProblems({ ...base, DEPLOY_ENV: 'staging', DEV_MODE: true, WHATSAPP_APP_SECRET: undefined })).toEqual([]);
    expect(productionProblems({ ...base, DEPLOY_ENV: 'staging', JWT_SECRET: 'short' }).join()).toMatch(/JWT_SECRET/);
    expect(productionProblems({ ...base, DEV_MODE: true }).join()).toMatch(/DEPLOY_ENV=staging/);
  });

  it('never complains outside production', () => expect(productionProblems({ ...base, NODE_ENV: 'development', DEV_MODE: true })).toEqual([]));
});

describe('report card opening time', () => {
  it('counts never-opened units as 180 minutes once the threshold has passed', () => {
    // 1 of 10 units opened 5 minutes late: before, this scored as a 5-minute ward
    expect(averageOpeningMinutes([5], 9, true)).toBe(162.5);
    expect(averageOpeningMinutes([5], 9, false)).toBe(5);
    expect(averageOpeningMinutes([], 0, true)).toBeNull();
    expect(averageOpeningMinutes([-10], 0, true)).toBe(0);
  });
});

describe('WhatsApp service window', () => {
  const now = new Date('2027-02-18T12:00:00Z');
  it('is open only within 24h of the last inbound message', () => {
    expect(inServiceWindow({ lastInboundAt: null }, now)).toBe(false);
    expect(inServiceWindow({ lastInboundAt: new Date(now.getTime() - 3600_000) }, now)).toBe(true);
    expect(inServiceWindow({ lastInboundAt: new Date(now.getTime() - 24 * 3600_000) }, now)).toBe(false);
  });
});

describe('briefing timing (Lagos time, from poll-open)', () => {
  it('sends the T-48h round within 48h of polls opening, not at midnight UTC', () => {
    expect(briefingRoundDue(election, atLocalTime('2027-02-18', '08:00'))).toBeNull(); // 48.5h out
    expect(briefingRoundDue(election, atLocalTime('2027-02-18', '09:00'))).toBe('t48');
    expect(briefingRoundDue(election, atLocalTime('2027-02-19', '09:00'))).toBeNull(); // 23.5h out
  });

  it('sends the morning round from 06:00 Lagos time on election day', () => {
    expect(briefingRoundDue(election, atLocalTime('2027-02-20', '05:30'))).toBeNull();
    expect(briefingRoundDue(election, atLocalTime('2027-02-20', '06:05'))).toBe('morning');
    expect(briefingRoundDue(election, atLocalTime('2027-02-20', '12:00'))).toBeNull();
  });
});

describe('voice notes and reviewed translations', () => {
  it('turns spoken answers into what a typed message would be', async () => {
    const { normaliseTranscript } = await import('../src/routes/webhooks.js');
    expect(normaliseTranscript('Two.')).toBe('2');
    expect(normaliseTranscript('Mẹ́ta')).toBe('3');
    expect(normaliseTranscript('ɗaya')).toBe('1');
    expect(normaliseTranscript('Status 04 15 13 001')).toBe('Status 041513001');
    expect(normaliseTranscript('PIN 1 2 3 4 5 6')).toBe('PIN 123456');
  });

  it('uses a translation only when reviewed and its placeholders match', async () => {
    const { reviewedText } = await import('../src/services/i18n.js');
    const en = 'Reminder for {rider}: {item}.';
    expect(reviewedText({ text: 'Iranti fun {rider}: {item}.', reviewedBy: null }, en)).toBeUndefined();
    expect(reviewedText({ text: 'Iranti fun {rider}: {item}.', reviewedBy: 'Adebayo' }, en)).toBe('Iranti fun {rider}: {item}.');
    expect(reviewedText({ text: 'Iranti fun {name}: {item}.', reviewedBy: 'Adebayo' }, en)).toBeUndefined();
  });
});

describe('demo judging window', async () => {
  const { env } = await import('../src/config/env.js');
  const { inDemoWindow, isElectionDay } = await import('../src/services/elections.js');
  const demo = { ...election, name: 'Mock General Election (demo)', date: new Date('2026-12-15') } as Election;
  const set = (v: Partial<typeof env>) => Object.assign(env, v);
  const saved = { DEPLOY_ENV: env.DEPLOY_ENV, DEMO_WINDOW_START: env.DEMO_WINDOW_START, DEMO_WINDOW_END: env.DEMO_WINDOW_END };

  it('treats the demo election as today inside the window (Lagos date)', () => {
    set({ DEPLOY_ENV: 'staging', DEMO_WINDOW_START: '2026-12-14', DEMO_WINDOW_END: '2027-01-31' });
    const now = new Date('2026-12-20T23:30:00Z'); // 00:30 on 21 Dec in Lagos
    const e = inDemoWindow(demo, now);
    expect(e.date.toISOString().slice(0, 10)).toBe('2026-12-21');
    expect(isElectionDay(e, now)).toBe(true);
    set(saved);
  });

  it('leaves dates outside the window, production and real elections alone', () => {
    set({ DEPLOY_ENV: 'staging', DEMO_WINDOW_START: '2026-12-14', DEMO_WINDOW_END: '2027-01-31' });
    expect(inDemoWindow(demo, new Date('2027-02-05T12:00:00Z')).date).toEqual(demo.date);
    expect(inDemoWindow({ ...demo, name: 'General Election' }, new Date('2026-12-20T12:00:00Z')).date).toEqual(demo.date);
    set({ DEPLOY_ENV: 'production' });
    expect(inDemoWindow(demo, new Date('2026-12-20T12:00:00Z')).date).toEqual(demo.date);
    set(saved);
  });
});

describe('patch schemas', async () => {
  const { z } = await import('zod');
  const { patchOf } = await import('../src/lib/validate.js');
  it('leave fields that were not sent untouched (no defaults filled in)', () => {
    const s = z.object({ name: z.string(), pvcStatus: z.enum(['unknown', 'confirmed']).default('unknown') });
    expect(patchOf(s).parse({ name: 'Mama' })).toEqual({ name: 'Mama' });
    expect(patchOf(s).parse({ pvcStatus: 'confirmed' })).toEqual({ pvcStatus: 'confirmed' });
  });
});
