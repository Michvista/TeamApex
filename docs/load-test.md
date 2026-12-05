# Load test (5 December 2026)

**Setup:** one machine with 4 vCPU and 15 GB, running a single API process, Postgres 16 and Redis 7 on the same box. WhatsApp, SMS and LLM providers were mocked.

**Data:** the real Nnewi South and Nnewi North polling units (615 units, 30 wards), one verified reporter per unit, and 6,000 Buddies each with a Rider. Election day was set to the test day.

**Settings:** `DATABASE_URL ...?connection_limit=30`, `UV_THREADPOOL_SIZE=16`.

Reproduce:

```bash
cd backend
DATABASE_URL=postgresql://.../wakago_load BUDDIES=6000 npx tsx loadtest/setup.ts
# start the API (and worker) against that DB, then:
BASE_URL=http://localhost:4000 DURATION=20 CONNECTIONS=100 npx tsx loadtest/run.ts
```

## Results (100 concurrent connections, 20 s each)

| scenario | req/s | p50 ms | p97.5 ms | p99 ms | errors |
|---|---|---|---|---|---|
| public unit status (voters, frontend) | 2,408 | 39 | 61 | 68 | 0 |
| USSD voter lookup | 1,979 | 48 | 73 | 79 | 0 |
| tracker taps (reporter web app) | 411 | 240 | 299 | 319 | 0 |
| ward report card page | 355 | 277 | 332 | 362 | 0 |
| Gap Map GeoJSON | 1,259 | 74 | 131 | 150 | 0 |
| USSD reporter session (4 steps: menu, PIN, status, confirm) | 295 (≈74 sessions/s) | 211 | 792 | 1,071 | 0 |

**Worker fan-out:** 3,000 taps produced about 20,000 status nudges. Without the send limit, one worker process with concurrency 25 delivered 600 to 1,000 nudges/s. In production the limit is WhatsApp's throughput, not the worker.

## What the test found and fixed

1. **PIN hashing blocked the server.** `scryptSync` ran on the event loop at about 50 ms per USSD step, which capped reporter USSD at 21 req/s with 3.6 s median latency and timeouts. Every other request also stalled behind it.
   - Fix: async scrypt on the libuv pool (`UV_THREADPOOL_SIZE=16` in the Dockerfile).
   - Fix: a correct PIN is now remembered for the rest of the USSD session, so later steps skip scrypt.
   - Result: 295 req/s, p99 about 1 s (Africa's Talking allows a few seconds per step).
2. **Nudge send rate was hard-coded at 40/s.** A morning burst of 20,000 status updates took about 9 minutes to drain. It is now `NUDGE_RATE_PER_SEC` (default 70, under WhatsApp's default 80 msg/s per number) and `NUDGE_CONCURRENCY` (25).

## Capacity planning

- **Pilot (615 units, about 6,000 Buddies):** comfortably within one small instance. About 18,000 status nudges on election morning take about 4 minutes at 70/s.
- **Reporters nationally (177k units):** if 30% of units tap in the first 30 minutes, that is about 30 taps/s, well within one instance.
- **Voter lookups** are the open-ended load. Status is Redis-cached, and each extra API instance adds about 2,000 req/s. Run 2 or more instances behind the load balancer.
- **WhatsApp is the real ceiling.** At the default 80 msg/s per number, 1 million Buddies × 3 status messages would take about 10 hours. Before scaling beyond the pilot, ask Meta to raise the number's throughput tier (up to 1,000 msg/s), or split Buddies across several numbers, and raise `NUDGE_RATE_PER_SEC` to match.
- Set Prisma's `connection_limit` in `DATABASE_URL`: about 30 per API instance. Keep the total under Postgres `max_connections`, or put PgBouncer in front.
