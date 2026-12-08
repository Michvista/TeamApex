/**
 * Waka Go mock API. Implements the parts of docs/API.md the frontend uses,
 * with the same demo cast as backend/src/services/demoSeed.ts and the real
 * INEC wards and polling units of Nnewi South and Nnewi North.
 *
 * Use it for frontend work without Postgres/Redis, and as an offline backup
 * on demo day. The election date is TODAY (Lagos time) so tracker taps work.
 *
 *   node mock/server.mjs            # http://localhost:4000
 *
 * State lives in memory; restart to reset. POST /mock/reset also resets.
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4000);
const DATA = fileURLToPath(new URL('../../backend/data/inec/polling-units.csv.gz', import.meta.url));
const FALLBACK = fileURLToPath(new URL('./units.json', import.meta.url));
const LGAS = ['nnewisouth', 'nnewinorth'];
const STORY_WARD = '04-15-13';
const STORY_UNIT = '04-15-13-001';
const STALE_MIN = 120;

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function parseLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}
function loadUnits() {
  if (existsSync(DATA)) {
    const lines = gunzipSync(readFileSync(DATA)).toString('utf8').split('\n').slice(1);
    const out = [];
    for (const l of lines) {
      if (!l) continue;
      const [puCode, state, lga, ward, name, lat, lng] = parseLine(l);
      if (norm(state) !== 'anambra' || !LGAS.includes(norm(lga))) continue;
      out.push({ puCode, wardCode: puCode.split('-').slice(0, 3).join('-'), state, lga, ward, name, lat: lat ? Number(lat) : null, lng: lng ? Number(lng) : null });
    }
    return out;
  }
  return JSON.parse(readFileSync(FALLBACK, 'utf8'));
}
const RAW = loadUnits();

// ---------- helpers ----------
const lagosDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
const band = (s, kind) => kind === 'risk' ? (s >= 60 ? 'red' : s >= 35 ? 'amber' : 'green') : (s >= 80 ? 'green' : s >= 65 ? 'amber' : 'red');
const r1 = (n) => Math.round(n * 10) / 10;
const LABELS = {
  unknown: { en: 'No update yet', pcm: 'No update yet', ha: 'Babu labari tukuna', yo: 'Ko si iroyin sibe', ig: 'Enweghi ozi ugbu a' },
  materials_arrived: { en: 'Materials have arrived', pcm: 'Materials don land', ha: 'Kayan zabe sun iso', yo: 'Ohun elo idibo ti de', ig: 'Ngwa ntuli aka eruola' },
  bvas_ok: { en: 'BVAS is working', pcm: 'BVAS dey work', ha: 'BVAS na aiki', yo: 'BVAS n sise', ig: 'BVAS na-aru oru' },
  voting_started: { en: 'Voting has started', pcm: 'Voting don start', ha: 'An fara zabe', yo: 'Idibo ti bere', ig: 'Ntuli aka amalitela' },
  problem: { en: 'Problem reported', pcm: 'Problem dey', ha: 'An samu matsala', yo: 'Isoro wa', ig: 'Enwere nsogbu' },
};
class HttpError extends Error { constructor(status, code, message, details) { super(message); Object.assign(this, { status, code, details }); } }
const bad = (m, d) => new HttpError(400, 'bad_request', m, d);

// ---------- state ----------
let S;
function reset() {
  let seed = 42; const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const date = lagosDate();
  const election = { id: 'el-demo', name: 'General Election (demo, simulated)', date: `${date}T00:00:00.000Z`, pollOpenTime: '08:30', escalationThreshold: '10:00', isActive: true };
  const wards = new Map(); const units = new Map();
  for (const u of RAW) {
    if (!wards.has(u.wardCode)) wards.set(u.wardCode, { code: u.wardCode, name: u.ward, lga: u.lga, state: u.state, units: [] });
    wards.get(u.wardCode).units.push(u.puCode);
    const story = u.puCode === STORY_UNIT;
    const late = story ? 0.3 : r1(rand() * 0.6 * 10) / 10;
    const bvas = story ? 2 : Math.floor(rand() * rand() * 3);
    const flood = story ? true : rand() < 0.15;
    const insec = story ? 0 : rand() * rand();
    const dist = story ? 12 : r1(rand() * 25);
    const moved = !story && rand() < 0.03;
    const reasons = [];
    if (late >= 0.25) reasons.push(`Opened late in ${Math.round(late * 100)}% of past elections`);
    if (flood) reasons.push('Flooded in a past election');
    if (bvas) reasons.push(`${bvas} BVAS failure${bvas > 1 ? 's' : ''} in past elections`);
    if (dist >= 10) reasons.push(`${dist} km from the collation centre`);
    if (insec >= 0.4) reasons.push('Security incidents reported nearby before');
    const score = story ? 69 : Math.min(95, Math.round(late * 60 + (flood ? 18 : 0) + bvas * 8 + dist * 0.6 + insec * 25));
    const top = reasons.slice(0, 2);
    units.set(u.puCode, {
      code: u.puCode, wardCode: u.wardCode, name: u.name, address: `${u.name}, ${u.ward}, ${u.lga}`, lat: u.lat, lng: u.lng,
      relocated: moved, relocationNotice: moved ? 'Moved to the nearby primary school hall' : null,
      risk: { score, band: band(score, 'risk'), explanation: `Risk: ${score}/100. Main reasons: ${top.map((t, i) => `(${i + 1}) ${t}`).join(', ') || 'no strong risk factors'}.`, topReasons: top },
      status: 'unknown', statusUpdatedAt: null, votingStartedAt: null, taps: [],
    });
  }
  for (const w of wards.values()) {
    const story = w.code === STORY_WARD;
    const registered = w.units.length * (450 + Math.floor(rand() * 400));
    const coverage = story ? 0.61 : 0.55 + rand() * 0.4;
    const turnout = r1(25 + rand() * 25);
    const us = w.units.map((c) => units.get(c));
    const pts = us.filter((u) => u.lat != null);
    const lat = pts.reduce((s, u) => s + u.lat, 0) / Math.max(1, pts.length);
    const lng = pts.reduce((s, u) => s + u.lng, 0) / Math.max(1, pts.length);
    const relocated = us.filter((u) => u.relocated).length;
    const pvcCoveragePct = Math.round(coverage * 100);
    const readinessScore = story ? 56.4 : r1(pvcCoveragePct * 0.75 + turnout * 0.4 - relocated * 3);
    const riskScore = r1(us.reduce((s, u) => s + u.risk.score, 0) / us.length);
    Object.assign(w, {
      registeredVoters: registered, pvcCollectedEst: Math.round(registered * coverage), pvcCoveragePct, historicalTurnoutPct: turnout,
      unitCount: us.length, relocatedUnitCount: relocated, readinessScore, readinessBand: band(readinessScore), riskScore, riskBand: band(riskScore, 'risk'),
      updatedAt: new Date().toISOString(), inecOfficePhone: '+2348000000099', lat, lng, pastScore: r1(40 + rand() * 40),
    });
  }
  const checklist = [
    { key: 'pvc_status', label: "Confirm the Rider's PVC status (collected or not)" },
    { key: 'polling_unit', label: "Confirm the Rider's polling unit (check if it moved)" },
    { key: 'collection_deadline', label: 'Note the PVC collection deadline and plan a trip if needed' },
  ];
  const due = new Date(Date.parse(election.date) - 14 * 86400000).toISOString();
  const emeka = { id: 'bd-emeka', phone: '08031234567', name: 'Emeka', wardCode: STORY_WARD, unitCode: STORY_UNIT, languagePref: 'pcm', literacyLevel: 'standard', availability: 'anytime', pvcConfirmed: true, consentAt: new Date().toISOString(), riders: ['rd-chioma'] };
  const chioma = {
    id: 'rd-chioma', buddyId: emeka.id, name: 'Mama Chioma', pvcStatus: 'uncollected', assistNeeded: false, assistType: 'none', availability: 'anytime', unitCode: STORY_UNIT, releaseCode: 'CHIOMA',
    checklist: checklist.map((c, i) => ({ id: `ck-${i + 1}`, ...c, status: 'pending', dueAt: due, completedAt: null })), assist: null,
  };
  S = {
    election, wards, units,
    buddies: new Map([[emeka.id, emeka]]), riders: new Map([[chioma.id, chioma]]),
    reporters: new Map([['rp-bello', { id: 'rp-bello', phone: '08051234567', name: 'Corporal Bello', role: 'corps', unitCode: STORY_UNIT, verified: true }]]),
    staff: new Map([['st-admin', { id: 'st-admin', phone: '08000000001', name: 'Demo Admin', organisation: 'Waka Go', role: 'admin' }], ['st-cso', { id: 'st-cso', phone: '08000000002', name: 'Demo CSO Desk', organisation: 'Partner CSO (demo)', role: 'cso' }]]),
    otps: new Map(), nudges: [], escalations: [], clientIds: new Map(),
  };
  nudge(emeka, 'welcome', 'Welcome to Waka Go. You don carry Mama Chioma. Check her PVC this week.');
}
reset();

// ---------- views ----------
function wardView(w) {
  const { units: _u, lat: _a, lng: _b, pastScore: _p, inecOfficePhone: _i, pvcCollectedEst: _c, ...rest } = w;
  return rest;
}
function statusView(u, lang = 'en') {
  const last = u.statusUpdatedAt;
  const stale = !last || Date.now() - Date.parse(last) > STALE_MIN * 60000;
  return { inecPuCode: u.code, name: u.name, status: u.status, label: LABELS[u.status][lang] ?? LABELS[u.status].en, lastConfirmedAt: last, votingStartedAt: u.votingStartedAt, stale: u.status === 'unknown' ? false : stale };
}
function unitView(u) {
  const { taps: _t, wardCode: _w, ...rest } = u;
  return rest;
}
function riderView(r) {
  const u = S.units.get(r.unitCode);
  return { id: r.id, name: r.name, pvcStatus: r.pvcStatus, assistNeeded: r.assistNeeded, assistType: r.assistType, availability: r.availability, releaseCode: r.releaseCode,
    unit: u ? { code: u.code, name: u.name, relocated: u.relocated, relocationNotice: u.relocationNotice } : null, checklist: r.checklist, assist: r.assist };
}
function buddyView(b) {
  const { phone, riders: _r, ...rest } = b;
  return { ...rest, phoneMasked: `${phone.slice(0, 4)}****${phone.slice(-3)}`, unit: S.units.get(b.unitCode) ? { code: b.unitCode, name: S.units.get(b.unitCode).name } : null, ward: { code: b.wardCode, name: S.wards.get(b.wardCode)?.name } };
}
function nudge(buddy, trigger, content) {
  S.nudges.unshift({ id: randomUUID(), buddyId: buddy.id, trigger, content, channel: 'whatsapp', state: 'delivered', createdAt: new Date().toISOString(), deliveredAt: new Date().toISOString(), readAt: null });
}
function reportCard(w) {
  const us = w.units.map((c) => S.units.get(c));
  const covered = us.filter((u) => u.taps.length);
  const opened = covered.filter((u) => u.votingStartedAt);
  const open = Date.parse(`${S.election.date.slice(0, 10)}T07:30:00Z`);
  const avgOpeningMinutes = opened.length ? Math.round(opened.reduce((s, u) => s + Math.max(0, (Date.parse(u.votingStartedAt) - open) / 60000), 0) / opened.length) : null;
  const opening = avgOpeningMinutes == null ? null : Math.max(0, 100 - avgOpeningMinutes / 1.8);
  const weights = { readiness: 0.6, opening: opening == null ? 0 : 0.4 };
  const tot = weights.readiness + weights.opening;
  const score = r1((w.readinessScore * weights.readiness + (opening ?? 0) * weights.opening) / tot);
  return { score, band: band(score), components: { readiness: w.readinessScore, opening: opening == null ? null : r1(opening), turnout: null },
    weights: { readiness: r1(weights.readiness / tot), opening: r1(weights.opening / tot), turnout: 0 }, avgOpeningMinutes, unitsOpened: opened.length, unitsTotal: covered.length,
    escalations: S.escalations.filter((e) => e.wardCode === w.code).length, baselineBand: band(w.readinessScore), baselineScore: w.readinessScore, lastComputedAt: new Date().toISOString() };
}

// ---------- auth ----------
const sign = (p) => 'mock.' + Buffer.from(JSON.stringify({ ...p, exp: Date.now() + (p.kind === 'phone' ? 30 : 720) * 60000 })).toString('base64url');
function principal(req, ...kinds) {
  const h = req.headers.authorization ?? '';
  if (!h.startsWith('Bearer mock.')) throw new HttpError(401, 'unauthorized', 'Missing or invalid token');
  let p; try { p = JSON.parse(Buffer.from(h.slice(12), 'base64url').toString()); } catch { throw new HttpError(401, 'unauthorized', 'Invalid token'); }
  if (p.exp < Date.now()) throw new HttpError(401, 'unauthorized', 'Token expired');
  if (kinds.length && !kinds.includes(p.kind)) throw new HttpError(403, 'forbidden', `Needs a ${kinds.join(' or ')} token`);
  return p;
}
const phoneOk = (p) => typeof p === 'string' && /^0[789][01]\d{8}$/.test(p);
const findBy = (map, phone) => [...map.values()].find((x) => x.phone === phone);

// ---------- tracker ----------
function recordTap(rep, { status, clientTimestamp, clientId }) {
  if (!['materials_arrived', 'bvas_ok', 'voting_started', 'problem'].includes(status)) throw bad('Invalid status');
  if (clientId && S.clientIds.has(clientId)) return { ...S.clientIds.get(clientId), duplicate: true };
  const now = Date.now();
  let ts = clientTimestamp ? Date.parse(clientTimestamp) : now;
  if (Number.isNaN(ts)) throw bad('Invalid clientTimestamp');
  if (ts > now + 120000) throw bad('clientTimestamp is in the future');
  ts = Math.min(ts, now);
  if (now - ts > 6 * 3600000) throw bad('Submissions older than 6 hours are not accepted');
  const day = lagosDate();
  if (new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(ts)) !== day) throw bad('Status taps are only accepted on election day');
  const u = S.units.get(rep.unitCode);
  const iso = new Date(ts).toISOString();
  const syncedLate = now - ts > 10 * 60000;
  const row = { id: randomUUID(), status, timestamp: iso, syncedLate, channel: 'web', mine: true };
  u.taps.unshift(row);
  let applied = false;
  if (!u.statusUpdatedAt || Date.parse(u.statusUpdatedAt) <= ts) { u.status = status; u.statusUpdatedAt = iso; applied = true; }
  if (status === 'voting_started' && !u.votingStartedAt) u.votingStartedAt = iso;
  if (applied) {
    for (const r of S.riders.values()) {
      if (r.unitCode !== u.code) continue;
      const b = S.buddies.get(r.buddyId);
      const msg = { materials_arrived: `${u.name}: materials don land. Tell ${r.name} to get ready.`, bvas_ok: `${u.name}: BVAS dey work.`, voting_started: `${u.name}: voting don start! Carry ${r.name} go vote now. Bring PVC.`, problem: `${u.name}: problem reported. Wait for update before you go.` }[status];
      nudge(b, `status_${status}`, msg);
    }
    if (status === 'voting_started') for (const e of S.escalations) if (e.unitCode === u.code && !e.resolvedAt) e.resolvedAt = iso;
    if (status === 'problem') escalate(u, 'problem');
  }
  const result = { id: row.id, status, timestamp: iso, syncedLate, applied, duplicate: false };
  if (clientId) S.clientIds.set(clientId, result);
  return result;
}
function escalate(u, kind) {
  if (S.escalations.some((e) => e.unitCode === u.code && e.kind === kind && !e.resolvedAt)) return;
  const w = S.wards.get(u.wardCode);
  const [h, m] = S.election.escalationThreshold.split(':').map(Number);
  const now = new Date().toISOString();
  S.escalations.unshift({ id: randomUUID(), kind, unitCode: u.code, wardCode: w.code, triggeredAt: now, thresholdTime: new Date(Date.parse(S.election.date.slice(0, 10) + 'T00:00:00Z') + ((h - 1) * 60 + m) * 60000).toISOString(),
    lastStatus: u.status, recipients: [{ organisation: 'INEC Ward Desk (demo)', channel: 'sms', ok: true }, { organisation: 'Partner CSO Situation Room (demo)', channel: 'email', ok: true }],
    notifiedAt: now, attempts: 1, lastError: null, acknowledged: false, acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null });
  if (kind === 'no_start') for (const r of S.riders.values()) if (r.unitCode === u.code) nudge(S.buddies.get(r.buddyId), 'no_start', `${u.name} never start. No go home. Come back by 11am with ${r.name}. We don alert INEC and observers.`);
}
/** Same shape as prisma.escalationLog.findMany({ include: { unit: { include: { ward: true } } } }) */
function escView(e) {
  const u = S.units.get(e.unitCode); const w = S.wards.get(e.wardCode);
  const { unitCode, wardCode, resolvedAt, ...rest } = e;
  return { ...rest, unit: { inecPuCode: u.code, name: u.name, status: u.status, ward: { inecWardCode: w.code, name: w.name, lga: w.lga, state: w.state } } };
}
function escalationCheck() {
  let n = 0;
  for (const u of S.units.values()) if (u.taps.length || u.code === STORY_UNIT) if (!u.votingStartedAt) { const before = S.escalations.length; escalate(u, 'no_start'); if (S.escalations.length > before) n++; }
  return n;
}

// ---------- routes ----------
const routes = [];
const on = (method, path, fn) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

on('GET', '/health', () => ({ ok: true, mock: true }));
on('POST', '/mock/reset', () => { reset(); return { ok: true }; });

on('POST', '/v1/auth/otp/request', ({ body }) => {
  if (!phoneOk(body.phone)) throw bad('Enter a valid Nigerian phone number', { fieldErrors: { phone: ['Enter a valid Nigerian phone number'] } });
  const code = String(Math.floor(100000 + Math.random() * 900000));
  S.otps.set(body.phone, code);
  return { sent: true, devCode: code };
});
on('POST', '/v1/auth/otp/verify', ({ body }) => {
  const { phone, code, as } = body;
  if (!phoneOk(phone) || !code) throw bad('Phone and code are required');
  if (S.otps.get(phone) !== String(code)) throw bad('Wrong or expired code');
  S.otps.delete(phone);
  if (as === 'buddy') {
    const b = findBy(S.buddies, phone);
    return b ? { token: sign({ kind: 'buddy', id: b.id }), kind: 'buddy', registered: true } : { token: sign({ kind: 'phone', phone }), kind: 'phone', registered: false };
  }
  if (as === 'reporter') { const r = findBy(S.reporters, phone); if (!r) throw new HttpError(404, 'not_found', 'No reporter with this number'); return { token: sign({ kind: 'reporter', id: r.id }), kind: 'reporter', registered: true }; }
  if (as === 'staff') { const s = findBy(S.staff, phone); if (!s) throw new HttpError(403, 'forbidden', 'This number is not a staff account'); return { token: sign({ kind: 'staff', id: s.id }), kind: 'staff', registered: true }; }
  throw bad('as must be buddy, reporter or staff');
});
on('GET', '/v1/auth/me', ({ req }) => {
  const p = principal(req);
  if (p.kind === 'buddy') return { kind: 'buddy', buddy: buddyView(S.buddies.get(p.id)) };
  if (p.kind === 'reporter') { const { phone, ...r } = S.reporters.get(p.id); return { kind: 'reporter', reporter: r }; }
  if (p.kind === 'staff') { const { phone, ...s } = S.staff.get(p.id); return { kind: 'staff', staff: s }; }
  return { kind: 'phone' };
});

// buddies
const me = (req) => { const p = principal(req, 'buddy'); const b = S.buddies.get(p.id); if (!b) throw new HttpError(401, 'unauthorized', 'Account removed'); return b; };
on('POST', '/v1/buddies', ({ req, body }) => {
  const p = principal(req, 'phone');
  const fe = {};
  if (body.phone !== p.phone) fe.phone = ['Must match the verified phone'];
  if (!body.name?.trim()) fe.name = ['Required'];
  if (!S.wards.has(body.wardCode)) fe.wardCode = ['Pick your ward'];
  const u = S.units.get(body.unitCode);
  if (!u || u.wardCode !== body.wardCode) fe.unitCode = ['Pick a polling unit in your ward'];
  if (body.consent !== true) fe.consent = ['You need to agree to the data notice'];
  if (Object.keys(fe).length) throw bad('Check the form', { fieldErrors: fe });
  if (findBy(S.buddies, p.phone)) throw new HttpError(409, 'conflict', 'Already registered');
  const b = { id: randomUUID(), phone: p.phone, name: body.name.trim(), wardCode: body.wardCode, unitCode: body.unitCode, languagePref: body.languagePref ?? 'en', literacyLevel: body.literacyLevel ?? 'standard', availability: body.availability ?? 'anytime', pvcConfirmed: !!body.pvcConfirmed, consentAt: new Date().toISOString(), riders: [] };
  S.buddies.set(b.id, b);
  nudge(b, 'welcome', `Welcome to Waka Go, ${b.name}. Add one person you go carry go vote.`);
  return [201, { token: sign({ kind: 'buddy', id: b.id }), buddy: buddyView(b) }];
});
on('GET', '/v1/buddies/me', ({ req }) => buddyView(me(req)));
on('PATCH', '/v1/buddies/me', ({ req, body }) => {
  const b = me(req);
  for (const k of ['name', 'unitCode', 'languagePref', 'literacyLevel', 'availability', 'pvcConfirmed']) if (k in body) b[k] = body[k];
  return buddyView(b);
});
on('DELETE', '/v1/buddies/me', ({ req }) => { const b = me(req); for (const id of b.riders) S.riders.delete(id); S.buddies.delete(b.id); return [204]; });
on('GET', '/v1/buddies/me/riders', ({ req }) => me(req).riders.map((id) => riderView(S.riders.get(id))));
on('POST', '/v1/buddies/me/riders', ({ req, body }) => {
  const b = me(req);
  if (b.riders.length >= 1) throw new HttpError(409, 'conflict', 'You can carry one person for now');
  const unitCode = body.unitCode || b.unitCode;
  if (S.units.get(unitCode)?.wardCode !== b.wardCode) throw bad('The unit must be in your ward', { fieldErrors: { unitCode: ['Pick a unit in your ward'] } });
  const due = new Date(Date.parse(S.election.date) - 14 * 86400000).toISOString();
  const r = { id: randomUUID(), buddyId: b.id, name: body.name || 'Your Rider', pvcStatus: body.pvcStatus ?? 'unknown', assistNeeded: !!body.assistNeeded, assistType: body.assistType ?? 'none', availability: body.availability ?? 'anytime', unitCode, releaseCode: randomUUID().slice(0, 6).toUpperCase(),
    checklist: [['pvc_status', "Confirm the Rider's PVC status (collected or not)"], ['polling_unit', "Confirm the Rider's polling unit (check if it moved)"], ['collection_deadline', 'Note the PVC collection deadline and plan a trip if needed']].map(([key, label], i) => ({ id: randomUUID(), key, label, status: key === 'polling_unit' && body.unitCode ? 'done' : 'pending', dueAt: due, completedAt: null })),
    assist: body.assistNeeded ? { status: 'open', type: body.assistType } : null };
  S.riders.set(r.id, r); b.riders.push(r.id);
  return [201, riderView(r)];
});
const myRider = (req, id) => { const b = me(req); if (!b.riders.includes(id)) throw new HttpError(404, 'not_found', 'Rider not found'); return [b, S.riders.get(id)]; };
on('PATCH', '/v1/buddies/me/riders/:id', ({ req, body, params }) => {
  const [b, r] = myRider(req, params.id);
  if (body.unitCode && S.units.get(body.unitCode)?.wardCode !== b.wardCode) throw bad('The unit must be in your ward');
  for (const k of ['name', 'unitCode', 'pvcStatus', 'assistNeeded', 'assistType', 'availability']) if (k in body) r[k] = body[k];
  const mark = (key) => { const c = r.checklist.find((x) => x.key === key); if (c && c.status !== 'done') Object.assign(c, { status: 'done', completedAt: new Date().toISOString() }); };
  if (body.pvcStatus === 'confirmed') { mark('pvc_status'); const w = S.wards.get(b.wardCode); w.pvcCollectedEst++; w.pvcCoveragePct = Math.round((w.pvcCollectedEst / w.registeredVoters) * 1000) / 10; w.readinessScore = r1(w.readinessScore + 0.4); w.readinessBand = band(w.readinessScore); }
  if (body.unitCode) mark('polling_unit');
  if (body.assistNeeded) r.assist = { status: 'open', type: body.assistType ?? 'physical' };
  return riderView(r);
});
on('DELETE', '/v1/buddies/me/riders/:id', ({ req, params }) => { const [b, r] = myRider(req, params.id); b.riders = b.riders.filter((x) => x !== r.id); S.riders.delete(r.id); return [204]; });
on('POST', '/v1/buddies/me/checklist/:itemId', ({ req, body, params }) => {
  const b = me(req);
  for (const id of b.riders) {
    const c = S.riders.get(id).checklist.find((x) => x.id === params.itemId);
    if (!c) continue;
    if (!['done', 'escalate'].includes(body.action)) throw bad('action must be done or escalate');
    Object.assign(c, body.action === 'done' ? { status: 'done', completedAt: new Date().toISOString() } : { status: 'escalated' });
    if (body.action === 'escalate') nudge(b, 'escalated', `A volunteer coordinator in ${S.wards.get(b.wardCode).name} go call you about ${S.riders.get(id).name}.`);
    return c;
  }
  throw new HttpError(404, 'not_found', 'Checklist item not found');
});
on('GET', '/v1/buddies/me/briefing', ({ req }) => {
  const b = me(req);
  return { election: { id: S.election.id, name: S.election.name, date: S.election.date },
    riders: b.riders.map((id) => S.riders.get(id)).map((r) => {
      const u = S.units.get(r.unitCode);
      const early = u.risk.band === 'red' ? '07:00' : u.risk.band === 'amber' ? '07:30' : '08:30';
      const [h, m] = early.split(':').map(Number);
      return { riderId: r.id, riderName: r.name, unit: { code: u.code, name: u.name, address: u.address }, risk: u.risk,
        recommendedArrival: new Date(Date.parse(S.election.date.slice(0, 10) + 'T00:00:00Z') + ((h - 1) * 60 + m) * 60000).toISOString(),
        inecOfficePhone: '+2348000000099', bring: ['PVC'].concat(u.risk.topReasons.some((t) => t.includes('Flood')) ? ['Umbrella or raincoat'] : []), status: statusView(u, b.languagePref) };
    }) };
});
on('GET', '/v1/buddies/me/nudges', ({ req }) => { const b = me(req); return S.nudges.filter((n) => n.buddyId === b.id).slice(0, 50).map(({ buddyId, ...n }) => n); });

// public
const wardList = (q) => [...S.wards.values()].filter((w) => (!q.get('state') || w.state === q.get('state')) && (!q.get('lga') || w.lga === q.get('lga')));
on('GET', '/v1/gapmap/wards', ({ query }) => wardList(query).map(wardView));
on('GET', '/v1/gapmap/wards.geojson', ({ query }) => ({ type: 'FeatureCollection', features: wardList(query).filter((w) => w.lat).map((w) => {
  const d = 0.012;
  return { type: 'Feature', id: w.code, properties: wardView(w), geometry: { type: 'Polygon', coordinates: [[[w.lng - d, w.lat - d], [w.lng + d, w.lat - d], [w.lng + d, w.lat + d], [w.lng - d, w.lat + d], [w.lng - d, w.lat - d]]] } };
}) }));
on('GET', '/v1/gapmap/wards/:code', ({ params }) => {
  const w = S.wards.get(params.code); if (!w) throw new HttpError(404, 'not_found', 'Ward not found');
  return { ...wardView(w), inecOfficePhone: w.inecOfficePhone, units: w.units.map((c) => unitView(S.units.get(c))) };
});
on('GET', '/v1/gapmap/summary', () => {
  const m = new Map();
  for (const w of S.wards.values()) {
    const k = w.lga; const s = m.get(k) ?? { state: w.state, lga: w.lga, wards: 0, red: 0, amber: 0, green: 0, registered: 0, pvc: 0 };
    s.wards++; s[w.readinessBand]++; s.registered += w.registeredVoters; s.pvc += w.pvcCollectedEst; m.set(k, s);
  }
  return [...m.values()].map((s) => ({ ...s, pvcCoveragePct: Math.round((s.pvc / s.registered) * 1000) / 10 }));
});
on('GET', '/v1/units', ({ query }) => [...S.units.values()].filter((u) => (!query.get('wardCode') || u.wardCode === query.get('wardCode')) && (!query.get('q') || u.name.toLowerCase().includes(query.get('q').toLowerCase()) || u.code.includes(query.get('q')))).slice(0, 200).map(unitView));
on('GET', '/v1/units/:code', ({ params }) => {
  const u = S.units.get(params.code); if (!u) throw new HttpError(404, 'not_found', 'Polling unit not found');
  return { ...unitView(u), ward: wardView(S.wards.get(u.wardCode)), live: statusView(u) };
});
on('GET', '/v1/units/:code/status', ({ params, query }) => {
  const u = S.units.get(params.code); if (!u) throw new HttpError(404, 'not_found', 'Polling unit not found');
  const v = statusView(u, query.get('lang') ?? 'en');
  return { ...v, text: `${v.name}: ${v.label}.` };
});
on('GET', '/v1/reports/wards', () => {
  const rows = [...S.wards.values()].map((w) => ({ code: w.code, name: w.name, lga: w.lga, state: w.state, ...reportCard(w) }));
  rows.sort((a, b) => b.score - a.score);
  return { election: S.election, wards: rows.map((r) => ({ code: r.code, name: r.name, lga: r.lga, state: r.state, score: r.score, band: r.band, lgaRank: rows.filter((x) => x.lga === r.lga).indexOf(r) + 1, readinessScore: r.components.readiness, avgOpeningMinutes: r.avgOpeningMinutes, turnoutPct: null, lastComputedAt: r.lastComputedAt })) };
});
on('GET', '/v1/reports/wards/:code', ({ params }) => {
  const w = S.wards.get(params.code); if (!w) throw new HttpError(404, 'not_found', 'Ward not found');
  const all = [...S.wards.values()].filter((x) => x.lga === w.lga).map((x) => ({ code: x.code, name: x.name, score: reportCard(x).score })).sort((a, b) => b.score - a.score);
  const current = { ...reportCard(w), lgaRank: all.findIndex((x) => x.code === w.code) + 1 };
  return { ward: { code: w.code, name: w.name, lga: w.lga, state: w.state }, current: { ...current, electionId: S.election.id, electionName: S.election.name, readinessScore: w.readinessScore, lgaWardCount: all.length },
    history: [{ electionId: 'el-2023', electionName: 'General Election 2023', date: '2023-02-25T00:00:00.000Z', score: w.pastScore, band: band(w.pastScore) }, { electionId: S.election.id, electionName: S.election.name, date: S.election.date, score: current.score, band: current.band }],
    lgaRanking: all.map((x, i) => ({ ...x, band: band(x.score), rank: i + 1 })),
    escalationLog: S.escalations.filter((e) => e.wardCode === w.code).map((e) => ({ unitCode: e.unitCode, unitName: S.units.get(e.unitCode).name, kind: e.kind, triggeredAt: e.triggeredAt, thresholdTime: e.thresholdTime, acknowledged: e.acknowledged })),
    source: 'Crowdsourced tracker reports and INEC public data. Scores operational performance only; does not assess results or individuals.' };
});
on('GET', '/v1/escalations', ({ query }) => S.escalations.filter((e) => !query.get('wardCode') || e.wardCode === query.get('wardCode')).map((e) => { const { recipients, acknowledgedBy, ...v } = escView(e); return v; }));
on('GET', '/v1/media', ({ query }) => ['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights'].filter((t) => !query.get('topic') || t === query.get('topic')).flatMap((topic) => ['en', 'pcm', 'ha', 'yo', 'ig'].filter((l) => !query.get('language') || l === query.get('language')).map((language) => ({ id: `${topic}-${language}`, kind: 'audio', topic, language, title: `${topic.replace(/_/g, ' ')} (${language})`, url: null, reviewedBy: ['en', 'pcm'].includes(language) ? 'team' : null }))));
on('GET', '/v1/elections/active', () => S.election);

// tracker
const rep = (req) => S.reporters.get(principal(req, 'reporter').id);
on('GET', '/v1/tracker/me', ({ req }) => {
  const r = rep(req); const u = S.units.get(r.unitCode); const w = S.wards.get(u.wardCode);
  return { reporter: { id: r.id, name: r.name, role: r.role, verified: r.verified }, unit: { code: u.code, name: u.name, ward: w.name, lga: w.lga }, live: statusView(u), recent: u.taps.slice(0, 20), options: ['materials_arrived', 'bvas_ok', 'voting_started', 'problem'] };
});
on('POST', '/v1/tracker/taps', ({ req, body }) => { const r = recordTap(rep(req), body); return [r.duplicate ? 200 : 201, r]; });
on('POST', '/v1/tracker/sync', ({ req, body }) => {
  const r = rep(req);
  if (!Array.isArray(body.taps) || !body.taps.length || body.taps.length > 100) throw bad('taps must have 1 to 100 items');
  const t = (x) => (x.clientTimestamp ? Date.parse(x.clientTimestamp) : Date.now());
  return { results: [...body.taps].sort((a, b) => t(a) - t(b)).map((x) => { try { return { clientId: x.clientId, ok: true, ...recordTap(r, x) }; } catch (e) { return { clientId: x.clientId, ok: false, error: e.message }; } }) };
});

// admin
const staff = (req) => S.staff.get(principal(req, 'staff').id);
on('GET', '/v1/admin/dashboard', ({ req }) => {
  staff(req);
  const covered = [...S.units.values()].filter((u) => u.code === STORY_UNIT || u.taps.length);
  const riders = [...S.riders.values()];
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  return {
    election: { id: S.election.id, name: S.election.name, date: S.election.date },
    metrics: {
      buddyRiderPairs: { value: riders.length, target: 200 },
      pvcConfirmationRate: { value: pct(riders.filter((r) => r.pvcStatus === 'confirmed').length, riders.length), target: 70, unit: '%' },
      unitsWithTrackerTap: { value: pct(covered.filter((u) => u.taps.length).length, covered.length), target: 80, unit: '%' },
      nudgeDeliveryRate: { value: 100, target: 90, unit: '%' },
      assistConfirmed: { value: riders.filter((r) => r.assist?.status === 'matched').length, target: 20 },
      escalationsSent: { value: S.escalations.filter((e) => e.kind === 'no_start').length },
      wardsWithReportCard: { value: 100, target: 100, unit: '%' },
    },
    totals: { buddies: S.buddies.size, riders: riders.length, unitsTotal: S.units.size, unitsCovered: covered.length, wards: S.wards.size },
    escalationsUndelivered: S.escalations.filter((e) => !e.notifiedAt).length,
    llm: { window: '1h', gemini: 0, groq: S.nudges.length, template: 0, rejected: 0 },
  };
});
on('GET', '/v1/admin/escalations', ({ req }) => { staff(req); return S.escalations.map(escView); });
on('POST', '/v1/admin/escalations/:id/ack', ({ req, params }) => {
  const s = staff(req); const e = S.escalations.find((x) => x.id === params.id);
  if (!e) throw new HttpError(404, 'not_found', 'Escalation not found');
  if (!e.acknowledged) Object.assign(e, { acknowledged: true, acknowledgedAt: new Date().toISOString(), acknowledgedBy: s.id });
  return escView(e);
});
on('POST', '/v1/admin/jobs/:job', ({ req, params }) => {
  staff(req);
  if (params.job === 'escalation-check') return { job: params.job, escalated: escalationCheck() };
  return { job: params.job, ok: true };
});

// ---------- server ----------
const ORIGINS = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173,http://localhost:3000').split(',');
http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && (ORIGINS.includes(origin) || ORIGINS.includes('*'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  const send = (status, data) => {
    if (status === 204) { res.writeHead(204); return res.end(); }
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data));
  };
  try {
    let raw = ''; for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re); if (!m) continue;
      const out = await r.fn({ req, body, query: url.searchParams, params: m.groups ?? {} });
      return Array.isArray(out) && typeof out[0] === 'number' ? send(out[0], out[1]) : send(200, out);
    }
    send(404, { error: { code: 'not_found', message: `No route ${req.method} ${url.pathname}` } });
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
    if (e instanceof SyntaxError) return send(400, { error: { code: 'bad_request', message: 'Invalid JSON' } });
    console.error(e); send(500, { error: { code: 'internal', message: 'Something went wrong' } });
  }
}).listen(PORT, () => console.log(`Waka Go mock API on http://localhost:${PORT} (${S.units.size} units, ${S.wards.size} wards, election ${S.election.date.slice(0, 10)})`));
