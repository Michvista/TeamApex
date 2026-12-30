import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /**
   * With NODE_ENV=production: "production" (real voters) or "staging" (a hosted
   * test deploy for the frontend team: DEV_MODE allowed, demo data only).
   */
  DEPLOY_ENV: z.enum(['production', 'staging']).default('production'),
  PORT: z.coerce.number().default(4000),
  /** Render sets RENDER_EXTERNAL_URL automatically */
  /** Use machine-drafted ha/yo/ig translations before native-speaker review. Staging only (demos). */
  I18N_USE_DRAFTS: bool.prefault('false'),
  /** The frontend's public address (sign-up link in WhatsApp replies). Unset: replies say "the Waka Go app". */
  WEB_APP_URL: z.string().url().optional(),
  PUBLIC_BASE_URL: z.string().default(process.env.RENDER_EXTERNAL_URL ?? 'http://localhost:4000'),
  /** run the BullMQ worker inside the API process (small/staging deploys: one service instead of two) */
  EMBEDDED_WORKER: bool.prefault('false'),
  /** Also serve the built web app (public/web) from this server, e.g. a single Azure App Service */
  SERVE_WEB: bool.prefault('false'),
  /** Answer public GETs from memory and refresh them in the background (see lib/microCache.ts). */
  PUBLIC_CACHE: bool.prefault('false'),
  /** "memory" keeps rate-limit counters in this process instead of Redis: only for a single-instance deploy. */
  RATE_LIMIT_STORE: z.enum(['redis', 'memory']).default('redis'),
  /** on start, load the Nnewi demo data if the database has no wards yet (never wipes data) */
  SEED_DEMO: bool.prefault('false'),
  /**
   * Staging only: a judging window (YYYY-MM-DD, Lagos dates) for the demo election. On any day in the window
   * the demo election is treated as happening today, so election-day features (reporter taps, live status,
   * escalation) can be tried on whichever day someone visits. The stored election date never changes.
   */
  DEMO_WINDOW_START: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  DEMO_WINDOW_END: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Comma-separated list of allowed frontend origins */
  CORS_ORIGINS: z.string().default('http://localhost:3000'),

  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  /** PEM of a private CA that signed the Redis server's TLS certificate (rediss:// on a managed provider). Literal \n is accepted. */
  REDIS_TLS_CA: z.string().optional(),
  /** Prefix for every Redis key (cache and queues), so two deploys can share one Redis without mixing data. */
  REDIS_PREFIX: z.string().regex(/^[A-Za-z0-9:_-]*$/).default(''),
  /** Skip Redis TLS certificate checks. Staging only: refused in production unless DEPLOY_ENV=staging. */
  REDIS_TLS_INSECURE: bool.prefault('false'),

  JWT_SECRET: z.string().min(16),
  /** Buddy / reporter token lifetime */
  JWT_TTL: z.string().default('7d'),
  /** Staff (dashboard) token lifetime; tokens are also re-checked against StaffUser.active */
  STAFF_JWT_TTL: z.string().default('12h'),
  /** Secret pepper for HMAC-SHA256 phone hashing */
  PHONE_HASH_PEPPER: z.string().min(8),
  /**
   * AES-256-GCM key for contactable phone numbers: 64 hex chars (used as-is) or
   * any random string of 32+ characters (SHA-256 derived), e.g. a Render generated value.
   */
  PHONE_ENC_KEY: z.string().min(32, 'PHONE_ENC_KEY must be 64 hex chars or a random string of 32+ characters'),

  /** When true, OTP codes are returned in the API response. Never allowed in production. */
  DEV_MODE: bool.prefault('false'),
  OTP_TTL_SECONDS: z.coerce.number().default(300),
  /** Max OTP SMS per day across all numbers (cost / abuse ceiling) */
  OTP_DAILY_BUDGET: z.coerce.number().default(5000),
  /** OTP request+verify calls per IP per 10 minutes */
  OTP_IP_LIMIT: z.coerce.number().default(20),
  /** Requests per minute per IP across the API */
  API_RATE_LIMIT_PER_MIN: z.coerce.number().default(300),
  /** outbound nudges per second across all workers (keep under the WhatsApp number's throughput tier) */
  NUDGE_RATE_PER_SEC: z.coerce.number().int().positive().default(70),
  // Idle BullMQ workers poll Redis. Longer waits cut idle traffic (matters on metered Redis such as Upstash);
  // new jobs are still picked up at once.
  // Minutes without real traffic before /health and frequent background checks stop querying the
  // database, so a free Neon database can sleep (see lib/activity.ts). 0 = never idle.
  IDLE_AFTER_MIN: z.coerce.number().int().min(0).default(30),
  WORKER_DRAIN_DELAY_S: z.coerce.number().int().positive().default(300),
  WORKER_STALLED_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  NUDGE_CONCURRENCY: z.coerce.number().int().positive().default(25),

  // --- AI ---
  GEMINI_API_KEY: z.string().optional(),
  /** "-latest" alias tracks Google's current Flash model; pin a dated id if you need stability */
  GEMINI_MODEL: z.string().default('gemini-flash-latest'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** model for offline translation drafts (npm run i18n:translate) */
  GROQ_TRANSLATE_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** speech-to-text model for WhatsApp voice notes */
  GROQ_STT_MODEL: z.string().default('whisper-large-v3'),
  VOICE_NOTES_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  /** Languages the LLM may write in. Others always use native-speaker-reviewed templates. */
  LLM_LANGUAGES: z.string().default('en,pcm'),

  // --- WhatsApp Cloud API ---
  /** Who carries WhatsApp: Meta's Cloud API directly, or Twilio (works with Twilio's sandbox before Meta approval) */
  WHATSAPP_PROVIDER: z.enum(['meta', 'twilio']).default('meta'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  /** Twilio WhatsApp sender in E.164, e.g. +14155238886 for the sandbox */
  TWILIO_WHATSAPP_FROM: z.string().optional(),
  /** Approved Twilio Content templates as JSON: {"wakago_reminder_en": "HX...", ...}. Missing ones are sent as plain text. */
  TWILIO_CONTENT_SIDS: z.string().default('{}'),
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().default('wakago-verify'),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_API_VERSION: z.string().default('v26.0'),
  /** Prefix of the approved Meta template names, e.g. wakago_status_voting_started */
  WHATSAPP_TEMPLATE_PREFIX: z.string().default('wakago_'),
  /** Meta locale code each language's templates are registered under (lang:code,...). */
  WHATSAPP_TEMPLATE_LOCALES: z.string().default('en:en,pcm:en,ha:en,yo:en,ig:en'),

  // --- Africa's Talking (SMS / USSD / OTP) ---
  AT_USERNAME: z.string().default('sandbox'),
  AT_API_KEY: z.string().optional(),
  AT_SENDER_ID: z.string().optional(),
  /** Secret in the callback URL configured on Africa's Talking: /webhooks/at/<token>/ussd */
  AT_WEBHOOK_TOKEN: z.string().optional(),
  /** Optional comma-separated IP allowlist for Africa's Talking callbacks */
  AT_ALLOWED_IPS: z.string().optional(),
  USSD_SHORTCODE: z.string().default('*347*925#'),

  // --- Email (escalation alerts) ---
  /** e.g. smtps://user:pass@smtp.example.org:465 ; unset => emails are logged */
  SMTP_URL: z.string().optional(),
  EMAIL_FROM: z.string().default('Waka Go Alerts <alerts@wakago.ng>'),

  // --- Weather ---
  WEATHER_API_URL: z.string().default('https://api.open-meteo.com/v1/forecast'),
  WEATHER_ENABLED: bool.prefault('false'),

  /** JSON file written by `npm run risk:train`; defaults are used when unset */
  RISK_WEIGHTS_FILE: z.string().optional(),

  // --- Behaviour ---
  MAX_RIDERS_PER_BUDDY: z.coerce.number().default(1),
  SMS_FALLBACK_DELAY_MS: z.coerce.number().default(10 * 60 * 1000),
  LATE_SYNC_MAX_HOURS: z.coerce.number().default(6),
  STALE_STATUS_MINUTES: z.coerce.number().default(120),
  DATA_RETENTION_DAYS: z.coerce.number().default(90),
  ESCALATION_MAX_ATTEMPTS: z.coerce.number().default(6),
  RUN_SCHEDULERS: bool.prefault('true'),
  HTTP_TIMEOUT_MS: z.coerce.number().default(10000),

  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
});

type Env = z.infer<typeof schema>;

const KNOWN_DEFAULTS = ['change-me', 'dev-only', 'dev-pepper', 'test-secret', 'test-pepper'];

/** Settings that are fine on a laptop but dangerous in production. Exported for tests. */
export function productionProblems(e: Env): string[] {
  if (e.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  if (e.DEV_MODE && e.DEPLOY_ENV !== 'staging') problems.push('DEV_MODE must be false (it returns OTP codes in API responses). Use DEPLOY_ENV=staging for a test deploy.');
  if (/^(.)\1+$/.test(e.PHONE_ENC_KEY) || KNOWN_DEFAULTS.some((d) => e.PHONE_ENC_KEY.includes(d))) problems.push('PHONE_ENC_KEY is a placeholder; generate one with `openssl rand -hex 32`');
  if (e.JWT_SECRET.length < 32 || KNOWN_DEFAULTS.some((d) => e.JWT_SECRET.includes(d))) problems.push('JWT_SECRET must be a random string of at least 32 characters');
  if (e.PHONE_HASH_PEPPER.length < 16 || KNOWN_DEFAULTS.some((d) => e.PHONE_HASH_PEPPER.includes(d))) problems.push('PHONE_HASH_PEPPER must be a random string of at least 16 characters');
  // WhatsApp secrets are only needed once WhatsApp is switched on (without them inbound webhooks are refused)
  if (e.WHATSAPP_PROVIDER === 'twilio' && e.TWILIO_ACCOUNT_SID && !e.TWILIO_AUTH_TOKEN) problems.push('TWILIO_AUTH_TOKEN is required with TWILIO_ACCOUNT_SID (it also verifies webhook signatures)');
  if (e.WHATSAPP_TOKEN && !e.WHATSAPP_APP_SECRET) problems.push('WHATSAPP_APP_SECRET is required when WHATSAPP_TOKEN is set (to verify webhook signatures)');
  if (e.WHATSAPP_TOKEN && e.WHATSAPP_VERIFY_TOKEN === 'wakago-verify') problems.push('WHATSAPP_VERIFY_TOKEN must not be the default');
  if (e.I18N_USE_DRAFTS && e.DEPLOY_ENV !== 'staging') problems.push('I18N_USE_DRAFTS must be false in production: Hausa, Yoruba and Igbo text needs native-speaker review first');
  if (e.REDIS_TLS_INSECURE && e.DEPLOY_ENV !== 'staging') problems.push('REDIS_TLS_INSECURE must be false in production; set REDIS_TLS_CA to the provider CA instead');
  if (!e.AT_WEBHOOK_TOKEN || e.AT_WEBHOOK_TOKEN.length < 24) problems.push("AT_WEBHOOK_TOKEN (24+ chars) is required to authenticate Africa's Talking callbacks");
  return problems;
}

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const problems = productionProblems(parsed.data);
if (problems.length) {
  // eslint-disable-next-line no-console
  console.error(`Refusing to start in production:\n - ${problems.join('\n - ')}`);
  process.exit(1);
}

export const env = parsed.data;
export const corsOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
export const llmLanguages = new Set(env.LLM_LANGUAGES.split(',').map((s) => s.trim()));
