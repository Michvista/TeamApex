/**
 * Election-day load test. Needs the API (and worker) running against the
 * load-test database prepared by loadtest/setup.ts.
 *
 *   BASE_URL=http://localhost:4000 DURATION=30 CONNECTIONS=100 npx tsx loadtest/run.ts
 */
import { readFileSync } from 'node:fs';
import autocannon, { type Result } from 'autocannon';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const DURATION = Number(process.env.DURATION ?? 30);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 100);
const AT_TOKEN = process.env.AT_WEBHOOK_TOKEN || 'load';
const only = process.env.ONLY?.split(',');

const fx = JSON.parse(readFileSync('loadtest/fixtures.json', 'utf8')) as {
  units: { code: string; digits: string }[];
  reporterTokens: string[];
  reporterPhones: string[];
};
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
let seq = 0;
const STATUSES = ['materials_arrived', 'bvas_ok', 'voting_started', 'problem'];

/** A reporter's real USSD session: 4 sequential requests on one connection with the same sessionId. */
const USSD_SESSION = ['6', '6*123456', '6*123456*{c}', '6*123456*{c}*1'].map((text, step) => ({
  method: 'POST' as const,
  path: `/webhooks/at/${AT_TOKEN}/ussd`,
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  setupRequest: (r: Record<string, unknown>, ctx: Record<string, unknown>) => {
    if (step === 0) Object.assign(ctx, { id: `r${process.pid}-${++seq}`, i: Math.floor(Math.random() * fx.reporterPhones.length), c: 1 + (seq % 4) });
    return { ...r, body: `sessionId=${ctx.id}&phoneNumber=${encodeURIComponent(fx.reporterPhones[ctx.i as number]!)}&text=${text.replace('{c}', String(ctx.c))}` };
  },
}));

type Req = { method?: 'GET' | 'POST'; path: string; headers?: Record<string, string>; body?: string };
const scenarios: Record<string, () => Req> = {
  'public status (voters / frontend)': () => ({ path: `/v1/units/${pick(fx.units).code}/status` }),
  'USSD voter lookup': () => ({
    method: 'POST',
    path: `/webhooks/at/${AT_TOKEN}/ussd`,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `sessionId=v${++seq}&phoneNumber=%2B2348${String(seq % 1e9).padStart(9, '0')}&text=2*${pick(fx.units).digits}`,
  }),
  'tracker taps (reporters)': () => {
    const i = Math.floor(Math.random() * fx.reporterTokens.length);
    return {
      method: 'POST',
      path: '/v1/tracker/taps',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fx.reporterTokens[i]}` },
      body: JSON.stringify({ status: pick(STATUSES), clientId: `load-${process.pid}-${++seq}` }),
    };
  },
  'ward report card page': () => ({ path: `/v1/reports/wards/${pick(fx.units).code.slice(0, 8)}` }),
  'gap map geojson': () => ({ path: '/v1/gapmap/wards.geojson' }),
};

const bad = new Map<string, number>();

function run(name: string, make: (() => Req) | null, sequence?: unknown[]): Promise<Result> {
  bad.clear();
  return new Promise((resolve, reject) => {
    const inst = autocannon(
      {
        url: BASE,
        method: (sequence ? 'POST' : (make!().method ?? 'GET')) as 'GET' | 'POST',
        connections: CONNECTIONS,
        duration: DURATION,
        requests: (sequence ?? [{ setupRequest: (r: Record<string, unknown>) => ({ ...r, method: 'GET', ...make!() }) }]).map((q) => ({
            ...(q as object),
            onResponse: (status: number, body: string) => {
              if (status >= 300) {
                const k = `${status} ${body.slice(0, 80)}`;
                bad.set(k, (bad.get(k) ?? 0) + 1);
              }
            },
          })) as never,
      },
      (err, res) => (err ? reject(err) : resolve(res)),
    );
    process.once('SIGINT', () => inst.stop());
  });
}

async function main() {
  const rows: string[] = [];
  const all: [string, (() => Req) | null, unknown[]?][] = [
    ...Object.entries(scenarios).map(([n, m]) => [n, m] as [string, () => Req]),
    ['USSD reporter session (4 steps, PIN, confirm)', null, USSD_SESSION],
  ];
  for (const [name, make, sequence] of all) {
    if (only && !only.some((o) => name.includes(o))) continue;
    const r = await run(name, make, sequence);
    const ok = r['2xx'];
    const row = `| ${name} | ${Math.round(r.requests.average)} | ${r.latency.p50} | ${r.latency.p97_5} | ${r.latency.p99} | ${r.latency.max} | ${ok} | ${r.non2xx} | ${r.errors + r.timeouts} |`;
    console.log(row);
    for (const [k, n] of [...bad].sort((a, b) => b[1] - a[1]).slice(0, 3)) console.log(`    ${n} x ${k}`);
    rows.push(row);
  }
  console.log(`\n${CONNECTIONS} connections, ${DURATION}s each\n| scenario | req/s | p50 ms | p97.5 ms | p99 ms | max ms | 2xx | non-2xx | errors |\n|---|---|---|---|---|---|---|---|---|\n${rows.join('\n')}`);
}

main();
