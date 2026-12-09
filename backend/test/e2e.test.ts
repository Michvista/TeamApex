/**
 * End-to-end: the Build Doc §14 demo story through the real API, Postgres and
 * Redis. Queue jobs are drained by calling the worker's service functions.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { closeQueues, queue, type DeliverJob } from '../src/queues/index.js';
import { requireActiveElection } from '../src/services/elections.js';
import { runEscalationCheck, runStalledCheck } from '../src/services/escalation.js';
import { applyReceipt, deliverNudge, sendSmsFallback } from '../src/services/messaging.js';
import { fanOutStatusChange, getUnitStatus } from '../src/services/tracker.js';
import { handleUssd } from '../src/services/ussd.js';
import { atLocalTime } from '../src/lib/time.js';
import { handleInbound } from '../src/routes/webhooks.js';

const app = createApp();
const STORY_WARD = '04-15-13'; // Ukpor I, Nnewi South (real INEC code)
const STORY_UNIT = '04-15-13-001'; // Umuezeani Village Hall I

async function login(phone: string, as: 'buddy' | 'reporter' | 'staff' = 'buddy') {
  await redis.del(`otp:rl:*`);
  const r1 = await request(app).post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await request(app).post('/v1/auth/otp/verify').send({ phone, code: r1.body.devCode, as }).expect(200);
  return r2.body as { token: string; kind: string; registered: boolean };
}

/** Run every queued "deliver" job through the real delivery path. */
async function drainNudges() {
  const jobs = await queue('nudges').getJobs(['waiting', 'delayed', 'prioritized']);
  const out = [];
  for (const j of jobs.filter((x) => x.name === 'deliver')) {
    out.push(await deliverNudge(j.data as DeliverJob));
    await j.remove();
  }
  return out.filter(Boolean);
}

async function drainTracker() {
  const jobs = await queue('tracker').getJobs(['waiting']);
  for (const j of jobs) {
    await fanOutStatusChange(j.data.unitId, j.data.status, new Date(j.data.timestamp));
    await j.remove();
  }
  return jobs.length;
}

let admin: string;
let emeka: string;

beforeAll(async () => {
  admin = (await login('08000000001', 'staff')).token;
  emeka = (await login('08031234567')).token;
});

afterAll(async () => {
  await closeQueues();
  await prisma.$disconnect();
  redis.disconnect();
});

describe('platform', () => {
  it('health check passes', async () => {
    const r = await request(app).get('/health').expect(200);
    expect(r.body).toEqual({ ok: true, db: true, redis: true });
  });

  it('rejects anonymous access to protected routes', async () => {
    await request(app).get('/v1/buddies/me').expect(401);
    await request(app).get('/v1/admin/dashboard').expect(401);
    await request(app).get('/v1/admin/dashboard').set('Authorization', `Bearer ${emeka}`).expect(403);
  });
});

describe('Scene 1: Gap Map flags the ward, Buddy registers and confirms PVC', () => {
  it('shows the story ward red with 61% PVC coverage', async () => {
    const r = await request(app).get(`/v1/gapmap/wards/${STORY_WARD}`).expect(200);
    expect(r.body.pvcCoveragePct).toBe(61);
    expect(r.body.readinessBand).toBe('red');
    expect(r.body.units).toHaveLength(15); // the ward's real polling units
    const geo = await request(app).get('/v1/gapmap/wards.geojson').expect(200);
    expect(geo.body.features).toHaveLength(30); // all wards in Nnewi South + North
  });

  it('a new Buddy registers via OTP and adds a Rider; a checklist is created', async () => {
    const v = await login('08061112222');
    expect(v.kind).toBe('phone');
    expect(v.registered).toBe(false);
    await request(app).post('/v1/buddies').set('Authorization', `Bearer ${v.token}`)
      .send({ phone: '08061112222', name: 'Ada', wardCode: STORY_WARD, consent: false }).expect(400);
    await request(app).post('/v1/buddies').set('Authorization', `Bearer ${v.token}`)
      .send({ phone: '08069999999', name: 'Ada', wardCode: STORY_WARD, consent: true }).expect(403);
    const reg = await request(app).post('/v1/buddies').set('Authorization', `Bearer ${v.token}`)
      .send({ phone: '08061112222', name: 'Ada', wardCode: STORY_WARD, languagePref: 'yo', consent: true }).expect(201);

    // different ward unit is refused: "the system confirms both are in the same ward"
    await request(app).post('/v1/buddies/me/riders').set('Authorization', `Bearer ${reg.body.token}`)
      .send({ unitCode: '04-14-01-001' }).expect(400);
    // an assistance need is disability-related data: refused unless the Rider agreed
    await request(app).post('/v1/buddies/me/riders').set('Authorization', `Bearer ${reg.body.token}`)
      .send({ name: 'Baba', unitCode: '04-15-13-002', assistNeeded: true, assistType: 'physical' }).expect(400);
    const rider = await request(app).post('/v1/buddies/me/riders').set('Authorization', `Bearer ${reg.body.token}`)
      .send({ name: 'Baba', unitCode: '04-15-13-002', pvcStatus: 'uncollected', assistNeeded: true, assistType: 'physical', assistConsent: true }).expect(201);
    expect(rider.body.checklist.map((c: { key: string }) => c.key)).toEqual(['pvc_status', 'polling_unit', 'collection_deadline', 'assist_plan']);
    expect(rider.body.assist).toEqual({ status: 'matched', type: 'physical' });

    // one Rider per Buddy by default
    await request(app).post('/v1/buddies/me/riders').set('Authorization', `Bearer ${reg.body.token}`).send({}).expect(409);

    const sent = await drainNudges();
    expect(sent.some((n) => n!.trigger === 'checklist')).toBe(true);
    // onboarding: a welcome explaining Buddies and Riders, fixed text, sent once
    const welcome = sent.find((n) => n!.trigger === 'welcome');
    expect(welcome?.content).toContain('Welcome to Waka Go');
    expect(welcome?.generatedBy).toBe('template');
  });

  it('Emeka marks Mama Chioma PVC collected and the ward score ticks upward', async () => {
    const before = (await request(app).get(`/v1/gapmap/wards/${STORY_WARD}`)).body;
    const riders = await request(app).get('/v1/buddies/me/riders').set('Authorization', `Bearer ${emeka}`).expect(200);
    const chioma = riders.body[0];
    expect(chioma.name).toBe('Mama Chioma');
    await request(app).patch(`/v1/buddies/me/riders/${chioma.id}`).set('Authorization', `Bearer ${emeka}`).send({ pvcStatus: 'confirmed' }).expect(200);
    const ward = await prisma.ward.findUniqueOrThrow({ where: { inecWardCode: STORY_WARD } });
    const raw = await prisma.ward.findUniqueOrThrow({ where: { inecWardCode: STORY_WARD } });
    expect(raw.pvcCollectedEst).toBe(Math.round(ward.registeredVoters * 0.61) + 1);
    const after = (await request(app).get(`/v1/gapmap/wards/${STORY_WARD}`)).body;
    expect(after.readinessScore).toBeGreaterThanOrEqual(before.readinessScore);
    const items = (await request(app).get('/v1/buddies/me/riders').set('Authorization', `Bearer ${emeka}`)).body[0].checklist;
    expect(items.find((i: { key: string }) => i.key === 'pvc_status').status).toBe('done');
  });

  it("another Buddy cannot touch Emeka's Rider", async () => {
    const other = (await login('08061112222')).token;
    const chiomaId = (await prisma.rider.findFirstOrThrow({ where: { name: 'Mama Chioma' } })).id;
    await request(app).delete(`/v1/buddies/me/riders/${chiomaId}`).set('Authorization', `Bearer ${other}`).expect(403);
  });

  it('WhatsApp quick reply completes a checklist item', async () => {
    const item = await prisma.checklistItem.findFirstOrThrow({ where: { rider: { name: 'Mama Chioma' }, key: 'polling_unit' } });
    await handleInbound({ from: '2348031234567', id: 'wamid.1', type: 'interactive', interactive: { button_reply: { id: `CHK:${item.id}:done` } } });
    expect((await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('done');
  });
});

describe('Scene 2: unit risk alert', () => {
  it('scores units with explainable top-two factors', async () => {
    const r = await request(app).post('/v1/admin/jobs/risk-score?sync=true').set('Authorization', `Bearer ${admin}`).expect(200);
    expect(r.body.result).toBe(615);
    const u = await request(app).get(`/v1/units/${STORY_UNIT}`).expect(200);
    expect(u.body.risk.band).toBe('red');
    expect(u.body.risk.score).toBeGreaterThanOrEqual(60);
    expect(u.body.risk.topReasons).toHaveLength(2);
    expect(u.body.risk.explanation).toMatch(/BVAS/);
    expect(u.body.risk.explanation).toMatch(/flooded/);
  });

  it('sends a personalised briefing to Emeka', async () => {
    await request(app).post('/v1/admin/jobs/briefings-t48?sync=true').set('Authorization', `Bearer ${admin}`).expect(200);
    const sent = await drainNudges();
    const brief = sent.find((n) => n!.trigger === 'risk_alert' && n!.language === 'pcm');
    expect(brief!.content).toMatch(/Your PU risk na \d+\/100/);
    expect(brief!.content).toMatch(/8:00/); // red => 30 min before 08:30 open

    // the same round is never sent twice
    await request(app).post('/v1/admin/jobs/briefings-t48?sync=true').set('Authorization', `Bearer ${admin}`).expect(200);
    expect(await drainNudges()).toHaveLength(0);

    const b = await request(app).get('/v1/buddies/me/briefing').set('Authorization', `Bearer ${emeka}`).expect(200);
    expect(b.body.riders[0].risk.band).toBe('red');
  });
});

describe('Scene 3: election morning, nothing has started', () => {
  it('stalled-unit nudge and 10:00 auto-escalation (once)', async () => {
    const election = await requireActiveElection();
    const nineFifteen = atLocalTime(election.date, '09:15');
    expect(await runStalledCheck(election, nineFifteen)).toBeGreaterThan(0);
    const stalled = await drainNudges();
    expect(stalled.find((n) => n!.content.startsWith('Your PU never start'))).toBeTruthy();

    expect(await runEscalationCheck(election, atLocalTime(election.date, '09:59'))).toHaveLength(0);
    const logs = await runEscalationCheck(election, atLocalTime(election.date, '10:01'));
    // only units with a verified reporter escalate: silence elsewhere means "no data", not "not started"
    expect(logs).toHaveLength(1);
    expect(await runEscalationCheck(election, atLocalTime(election.date, '10:02'))).toHaveLength(0);
    const log = await prisma.escalationLog.findFirstOrThrow({ where: { unit: { inecPuCode: STORY_UNIT } } });
    const recipients = log.recipients as { organisation: string; ok: boolean }[];
    expect(recipients.map((r) => r.organisation).sort()).toEqual(['INEC Ward Desk (demo)', 'Partner CSO Situation Room (demo)']);
    expect(log.notifiedAt).not.toBeNull();
    const esc = (await request(app).get(`/v1/escalations?wardCode=${STORY_WARD}`).expect(200)).body;
    expect(esc).toHaveLength(1);
    expect(esc[0].kind).toBe('no_start');
    await drainNudges();
  });

  it('per-zone escalation override delays the threshold', async () => {
    const election = await requireActiveElection();
    const { escalationThresholdAt } = await import('../src/services/elections.js');
    const e2 = { ...election, escalationOverrides: { Anambra: '10:30' } };
    expect(escalationThresholdAt(e2, 'Anambra').toISOString()).toBe(atLocalTime(election.date, '10:30').toISOString());
    expect(escalationThresholdAt(e2, 'Lagos').toISOString()).toBe(atLocalTime(election.date, '10:00').toISOString());
  });
});

describe('Scene 4: Corporal Bello taps the tracker (USSD + web + offline)', () => {
  const bello = { sessionId: 's1', phoneNumber: '+2348051234567' };

  // Taps are only accepted on election day, so this scene runs at 09:30 Lagos time on 2027-02-20.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(atLocalTime('2027-02-20', '09:30'));
  });
  afterAll(() => vi.useRealTimers());

  it('USSD menus', async () => {
    expect(await handleUssd({ ...bello, text: '' })).toMatch(/^CON Welcome to Waka Go/);
    expect(await handleUssd({ ...bello, text: '6' })).toBe('CON Enter your PIN:');
    expect(await handleUssd({ ...bello, text: '6*9999' })).toBe('END Wrong PIN.');
    expect(await handleUssd({ ...bello, text: '6*123456' })).toMatch(/1\. Materials don land/);
    expect(await handleUssd({ ...bello, text: '6*123456*1' })).toMatch(/^CON Confirm "Materials don land"/);
    expect(await handleUssd({ ...bello, text: '6*123456*1*2' })).toMatch(/^END Cancelled/);
    expect(await handleUssd({ ...bello, text: '6*123456*1*1' })).toMatch(/^END Recorded: Materials don land/);
    // AT retrying the same final step must not double-count
    await handleUssd({ ...bello, text: '6*123456*1*1' });
    expect(await prisma.unitStatus.count({ where: { unit: { inecPuCode: STORY_UNIT } } })).toBe(1);
    expect(await handleUssd({ sessionId: 's2', phoneNumber: '+2348099999999', text: '6' })).toMatch(/not registered/);

    // the materials tap reaches Emeka
    expect(await drainTracker()).toBe(1);
    const n = await drainNudges();
    expect(n[0]!.content).toMatch(/Materials don land/);
  });

  it('voter USSD status lookup by digits-only PU code', async () => {
    const out = await handleUssd({ sessionId: 's3', phoneNumber: '+2348031234567', text: '2*041513001' });
    expect(out).toMatch(/^END UMUEZEANI VILLAGE HALL I\nStatus: Materials don land/);
    expect(await handleUssd({ sessionId: 's3', phoneNumber: '+2348031234567', text: '1*999' })).toMatch(/not found/);
  });

  it('web tracker: offline queue sync with late flag, idempotency and ordering', async () => {
    const tok = (await login('08051234567', 'reporter')).token;
    const now = Date.now();
    const sync = await request(app).post('/v1/tracker/sync').set('Authorization', `Bearer ${tok}`).send({
      taps: [
        { status: 'voting_started', clientTimestamp: new Date(now - 30 * 60000).toISOString(), clientId: 'offline-0002' },
        { status: 'bvas_ok', clientTimestamp: new Date(now - 45 * 60000).toISOString(), clientId: 'offline-0001' },
        { status: 'problem', clientTimestamp: new Date(now - 7 * 3600000).toISOString(), clientId: 'offline-0003' },
      ],
    }).expect(200);
    const byId = Object.fromEntries(sync.body.results.map((r: { clientId: string }) => [r.clientId, r]));
    expect(byId['offline-0001'].syncedLate).toBe(true);
    expect(byId['offline-0002'].ok).toBe(true);
    expect(byId['offline-0003'].ok).toBe(false); // > 6 hours old

    const again = await request(app).post('/v1/tracker/taps').set('Authorization', `Bearer ${tok}`)
      .send({ status: 'voting_started', clientId: 'offline-0002' }).expect(200);
    expect(again.body.duplicate).toBe(true);

    // Backdated offline taps are older than Bello's live USSD tap, so the newest
    // submission still drives current status, but the opening time is recorded.
    let live = await request(app).get(`/v1/units/${STORY_UNIT}/status`).expect(200);
    expect(live.body.status).toBe('materials_arrived');
    expect(new Date(live.body.votingStartedAt).getTime()).toBe(new Date(now - 30 * 60000).getTime());
    expect(await drainTracker()).toBe(0);

    await request(app).post('/v1/tracker/taps').set('Authorization', `Bearer ${tok}`)
      .send({ status: 'voting_started', clientId: 'live-0004' }).expect(201);
    live = await request(app).get(`/v1/units/${STORY_UNIT}/status`).expect(200);
    expect(live.body.status).toBe('voting_started');
    // votingStartedAt keeps the EARLIEST start (submission time, not sync time)
    expect(new Date(live.body.votingStartedAt).getTime()).toBe(new Date(now - 30 * 60000).getTime());

    await drainTracker();
    const n = await drainNudges();
    expect(n.some((x) => x!.content === 'Voting don start for your PU! Time to go cast your vote.')).toBe(true);
  });

  it('marks status stale after 2 hours', async () => {
    const v = await getUnitStatus(STORY_UNIT, new Date(Date.now() + 3 * 3600000));
    expect(v!.stale).toBe(true);
  });
});

describe('delivery tracking and SMS fallback', () => {
  it('delivered WhatsApp nudges never fall back; undelivered ones do', async () => {
    const [a, b] = await prisma.nudge.findMany({ where: { channel: 'whatsapp', state: 'sent' }, take: 2 });
    await applyReceipt(a!.providerMsgId!, 'delivered');
    expect(await sendSmsFallback(a!.id)).toBeNull();
    const sms = await sendSmsFallback(b!.id);
    expect(sms!.channel).toBe('sms');
    expect(sms!.content.length).toBeLessThanOrEqual(160);
    // the full SMS version saved at send time, not just the first sentence of the WhatsApp text
    expect(b!.smsText).toBeTruthy();
    expect(sms!.content).toBe(b!.smsText);
    expect((await prisma.nudge.findUniqueOrThrow({ where: { id: b!.id } })).state).toBe('fell_back');
  });
});

describe('Scene 6: Ward Report Card', () => {
  it('computes cards, ranks within the LGA and renders a share image', async () => {
    await request(app).post(`/v1/admin/wards/${STORY_WARD}/results`).set('Authorization', `Bearer ${admin}`)
      .send({ votesCast: 3050, registered: 5000 }).expect(201);
    await request(app).post('/v1/admin/jobs/report-cards?sync=true').set('Authorization', `Bearer ${admin}`).expect(200);
    const r = await request(app).get(`/v1/reports/wards/${STORY_WARD}`).expect(200);
    expect(r.body.current.turnoutPct).toBe(61);
    expect(r.body.current.unitsOpened).toBe(1);
    expect(r.body.current.escalations).toBe(1);
    expect(r.body.lgaRanking).toHaveLength(20);
    expect(r.body.history).toHaveLength(2);
    const svg = await request(app).get(`/v1/reports/wards/${STORY_WARD}/card.svg`).expect(200);
    expect(svg.headers['content-type']).toMatch(/image\/svg\+xml/);
    const list = await request(app).get('/v1/reports/wards?lga=Nnewi%20South').expect(200);
    expect(list.body.wards).toHaveLength(20);
  });

  it('dashboard reports pilot success metrics', async () => {
    const r = await request(app).get('/v1/admin/dashboard').set('Authorization', `Bearer ${admin}`).expect(200);
    expect(r.body.metrics.buddyRiderPairs.value).toBe(2);
    expect(r.body.metrics.pvcConfirmationRate.value).toBe(50);
    // measured over covered units (a reporter or a tap), not all 50 units
    expect(r.body.metrics.unitsWithTrackerTap.value).toBe(100);
    expect(r.body.totals.unitsCovered).toBe(1);
    expect(r.body.escalationsUndelivered).toBe(0);
    expect(r.body.metrics.wardsWithReportCard.value).toBe(100);
  });
});

describe('admin data management', () => {
  it('onboards a reporter and returns the PIN exactly once', async () => {
    const r = await request(app).post('/v1/admin/reporters').set('Authorization', `Bearer ${admin}`)
      .send({ phone: '08077770000', role: 'observer', unitCode: '04-14-01-001' }).expect(201);
    expect(r.body.pin).toMatch(/^\d{6}$/);
    expect(r.body.verified).toBe(false); // must be verified by INEC, a CSO or an admin
    const list = await request(app).get('/v1/admin/reporters?unitCode=04-18-01-001').set('Authorization', `Bearer ${admin}`).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(r.body.pin);
  });

  it('CSO staff cannot create elections', async () => {
    const cso = (await login('08000000002', 'staff')).token;
    await request(app).post('/v1/admin/elections').set('Authorization', `Bearer ${cso}`).send({ name: 'x', date: '2027-01-01' }).expect(403);
  });

  it('coordinator-registered Rider is matched to an in-ward Buddy', async () => {
    const { matchRider } = await import('../src/services/buddy.js');
    const r = await request(app).post('/v1/admin/riders/unmatched').set('Authorization', `Bearer ${admin}`)
      .send({ wardCode: '04-14-02' }).expect(201);
    expect(await matchRider(r.body.id)).toBeNull(); // no Buddy in that ward yet

    const v = await login('08062223333');
    await request(app).post('/v1/buddies').set('Authorization', `Bearer ${v.token}`)
      .send({ phone: '08062223333', name: 'Ngozi', wardCode: '04-14-02', consent: true }).expect(201);
    const m = await matchRider(r.body.id);
    expect(m).not.toBeNull();
    expect((await prisma.checklistItem.count({ where: { riderId: r.body.id } }))).toBe(3);
  });

  it('Buddy can leave and their data is deleted', async () => {
    const t = (await login('08062223333')).token;
    await request(app).delete('/v1/buddies/me').set('Authorization', `Bearer ${t}`).expect(204);
    expect(await prisma.buddy.count({ where: { name: 'Ngozi' } })).toBe(0);
  });
});

describe('hardening', () => {
  it("Africa's Talking callbacks need the secret path token", async () => {
    const { env } = await import('../src/config/env.js');
    const saved = env.AT_WEBHOOK_TOKEN;
    env.AT_WEBHOOK_TOKEN = 'a'.repeat(32);
    try {
      await request(app).post('/webhooks/at/wrong-token/ussd').type('form').send({ sessionId: 'x', phoneNumber: '+2348031234567', text: '' }).expect(403);
      const ok = await request(app).post(`/webhooks/at/${'a'.repeat(32)}/ussd`).type('form').send({ sessionId: 'x', phoneNumber: '+2348031234567', text: '' }).expect(200);
      expect(ok.text).toMatch(/^CON Welcome to Waka Go/);
    } finally {
      env.AT_WEBHOOK_TOKEN = saved;
    }
  });

  it('taps outside election day are refused', async () => {
    const tok = (await login('08051234567', 'reporter')).token;
    const r = await request(app).post('/v1/tracker/taps').set('Authorization', `Bearer ${tok}`).send({ status: 'problem', clientId: 'off-day-1' }).expect(400);
    expect(r.body.error.message ?? JSON.stringify(r.body)).toMatch(/election day/);
  });

  it('wrong PINs pause the phone, then lock the account until a coordinator resets it', async () => {
    const { hashPhone } = await import('../src/lib/crypto.js');
    const created = await request(app).post('/v1/admin/reporters').set('Authorization', `Bearer ${admin}`)
      .send({ phone: '08077771111', role: 'corps', unitCode: '04-14-01-002', verified: true }).expect(201);
    const s = { sessionId: 'pin', phoneNumber: '+2348077771111' };
    for (let i = 0; i < 5; i++) expect(await handleUssd({ ...s, text: '6*000000' })).toBe('END Wrong PIN.');
    expect(await handleUssd({ ...s, text: `6*${created.body.pin}` })).toMatch(/Try again in 15 minutes/); // paused even with the right PIN
    await redis.del(`ussd:pinfail:${hashPhone('08077771111')}`); // the 15-minute window passes
    for (let i = 0; i < 4; i++) await handleUssd({ ...s, text: '6*000000' });
    expect(await handleUssd({ ...s, text: '6*000000' })).toMatch(/Account locked/);
    await redis.del(`ussd:pinfail:${hashPhone('08077771111')}`);
    expect(await handleUssd({ ...s, text: `6*${created.body.pin}` })).toMatch(/Account locked/);

    const reset = await request(app).patch(`/v1/admin/reporters/${created.body.id}`).set('Authorization', `Bearer ${admin}`).send({ resetPin: true }).expect(200);
    expect(reset.body.locked).toBe(false);
    expect(await handleUssd({ ...s, text: `6*${reset.body.pin}` })).toMatch(/^CON/);
  });

  it('an unverified reporter only learns their status after entering the right PIN', async () => {
    const r = await request(app).post('/v1/admin/reporters').set('Authorization', `Bearer ${admin}`)
      .send({ phone: '08077773333', role: 'observer', unitCode: '04-14-01-004' }).expect(201);
    const s = { sessionId: 'unv', phoneNumber: '+2348077773333' };
    expect(await handleUssd({ ...s, text: '6' })).toBe('CON Enter your PIN:');
    expect(await handleUssd({ ...s, text: '6*000000' })).toBe('END Wrong PIN.');
    expect(await handleUssd({ ...s, text: `6*${r.body.pin}` })).toMatch(/awaiting verification/);
  });

  it('only INEC, CSO or admin staff can verify reporters', async () => {
    const coord = await prisma.staffUser.create({ data: { phoneHash: (await import('../src/lib/crypto.js')).hashPhone('08000000003'), name: 'Coord', organisation: 'x', role: 'coordinator' } });
    const tok = (await login('08000000003', 'staff')).token;
    await request(app).post('/v1/admin/reporters').set('Authorization', `Bearer ${tok}`)
      .send({ phone: '08077772222', role: 'observer', unitCode: '04-14-01-003', verified: true }).expect(403);
    await prisma.staffUser.delete({ where: { id: coord.id } });
  });

  it('deactivating staff revokes their token on the next request', async () => {
    const cso = (await login('08000000002', 'staff')).token;
    await request(app).get('/v1/admin/dashboard').set('Authorization', `Bearer ${cso}`).expect(200);
    const staff = await prisma.staffUser.findFirstOrThrow({ where: { role: 'cso' } });
    await request(app).patch(`/v1/admin/staff/${staff.id}`).set('Authorization', `Bearer ${admin}`).send({ active: false }).expect(200);
    const r = await request(app).get('/v1/admin/dashboard').set('Authorization', `Bearer ${cso}`);
    expect([401, 403]).toContain(r.status);
    await request(app).patch(`/v1/admin/staff/${staff.id}`).set('Authorization', `Bearer ${admin}`).send({ active: true }).expect(200);
  });

  it('a nudge with the same dedup key is sent once', async () => {
    const buddy = await prisma.buddy.findFirstOrThrow({ where: { name: 'Emeka' } });
    const job = { buddyId: buddy.id, trigger: 'status_update', templateKey: 'status_voting_started', facts: {}, dedupKey: `test:${Date.now()}` } as unknown as DeliverJob;
    const [a, b] = await Promise.all([deliverNudge(job), deliverNudge(job)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('concurrent SMS fallbacks for one nudge send one SMS', async () => {
    const n = await prisma.nudge.findFirstOrThrow({ where: { channel: 'whatsapp', state: 'sent' } });
    const before = await prisma.nudge.count({ where: { channel: 'sms' } });
    const results = await Promise.all([sendSmsFallback(n.id), sendSmsFallback(n.id), sendSmsFallback(n.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prisma.nudge.count({ where: { channel: 'sms' } })).toBe(before + 1);
  });

  it('a Rider can end the pairing with their release code by USSD', async () => {
    const s = { sessionId: 'rel', phoneNumber: '+2348090000000' };
    const { id } = await prisma.rider.findUniqueOrThrow({ where: { releaseCode: 'CHIOMA' } });
    expect(await handleUssd({ ...s, text: '7*NOPE00' })).toMatch(/Code not found/);
    expect(await handleUssd({ ...s, text: '7*chioma' })).toMatch(/no longer paired/);
    const rider = await prisma.rider.findUniqueOrThrow({ where: { id } });
    expect(rider.dissolvedAt).not.toBeNull();
    expect(rider.name).toBeNull();
    expect(rider.buddyId).toBeNull();
  });
});
