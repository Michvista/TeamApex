import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  PUBLIC_BASE_URL: z.string().default('http://localhost:4000'),
  /** Comma-separated list of allowed frontend origins */
  CORS_ORIGINS: z.string().default('http://localhost:3000'),

  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(16),
  /** Buddy / reporter token lifetime */
  JWT_TTL: z.string().default('7d'),
  /** Staff (dashboard) token lifetime; tokens are also re-checked against StaffUser.active */
  STAFF_JWT_TTL: z.string().default('12h'),
  /** Secret pepper for HMAC-SHA256 phone hashing */
  PHONE_HASH_PEPPER: z.string().min(8),
  /** 32-byte hex key for AES-256-GCM encryption of contactable phone numbers */
  PHONE_ENC_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'PHONE_ENC_KEY must be 64 hex chars'),

  /** When true, OTP codes are returned in the API response. Never allowed in production. */
  DEV_MODE: bool.default('false'),
  OTP_TTL_SECONDS: z.coerce.number().default(300),
  /** Max OTP SMS per day across all numbers (cost / abuse ceiling) */
  OTP_DAILY_BUDGET: z.coerce.number().default(5000),
  /** OTP request+verify calls per IP per 10 minutes */
  OTP_IP_LIMIT: z.coerce.number().default(20),
  /** Requests per minute per IP across the API */
  API_RATE_LIMIT_PER_MIN: z.coerce.number().default(300),
  /** outbound nudges per second across all workers (keep under the WhatsApp number's throughput tier) */
  NUDGE_RATE_PER_SEC: z.coerce.number().int().positive().default(70),
  NUDGE_CONCURRENCY: z.coerce.number().int().positive().default(25),

  // --- AI ---
  GEMINI_API_KEY: z.string().optional(),
  /** "-latest" alias tracks Google's current Flash model; pin a dated id if you need stability */
  GEMINI_MODEL: z.string().default('gemini-flash-latest'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),
  /** model for offline translation drafts (npm run i18n:translate) */
  GROQ_TRANSLATE_MODEL: z.string().default('llama-3.3-70b-versatile'),
  /** speech-to-text model for WhatsApp voice notes */
  GROQ_STT_MODEL: z.string().default('whisper-large-v3'),
  VOICE_NOTES_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  /** Languages the LLM may write in. Others always use native-speaker-reviewed templates. */
  LLM_LANGUAGES: z.string().default('en,pcm'),

  // --- WhatsApp Cloud API ---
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
  WEATHER_ENABLED: bool.default('false'),

  /** JSON file written by `npm run risk:train`; defaults are used when unset */
  RISK_WEIGHTS_FILE: z.string().optional(),

  // --- Behaviour ---
  MAX_RIDERS_PER_BUDDY: z.coerce.number().default(1),
  SMS_FALLBACK_DELAY_MS: z.coerce.number().default(10 * 60 * 1000),
  LATE_SYNC_MAX_HOURS: z.coerce.number().default(6),
  STALE_STATUS_MINUTES: z.coerce.number().default(120),
  DATA_RETENTION_DAYS: z.coerce.number().default(90),
  ESCALATION_MAX_ATTEMPTS: z.coerce.number().default(6),
  RUN_SCHEDULERS: bool.default('true'),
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
  if (e.DEV_MODE) problems.push('DEV_MODE must be false (it returns OTP codes in API responses)');
  if (/^(.)\1{63}$/.test(e.PHONE_ENC_KEY)) problems.push('PHONE_ENC_KEY is a placeholder (all one digit); generate one with `openssl rand -hex 32`');
  if (e.JWT_SECRET.length < 32 || KNOWN_DEFAULTS.some((d) => e.JWT_SECRET.includes(d))) problems.push('JWT_SECRET must be a random string of at least 32 characters');
  if (e.PHONE_HASH_PEPPER.length < 16 || KNOWN_DEFAULTS.some((d) => e.PHONE_HASH_PEPPER.includes(d))) problems.push('PHONE_HASH_PEPPER must be a random string of at least 16 characters');
  if (!e.WHATSAPP_APP_SECRET) problems.push('WHATSAPP_APP_SECRET is required (unsigned WhatsApp webhooks would be accepted)');
  if (e.WHATSAPP_VERIFY_TOKEN === 'wakago-verify') problems.push('WHATSAPP_VERIFY_TOKEN must not be the default');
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
