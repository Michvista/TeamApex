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
  JWT_TTL: z.string().default('7d'),
  /** Secret pepper for HMAC-SHA256 phone hashing */
  PHONE_HASH_PEPPER: z.string().min(8),
  /** 32-byte hex key for AES-256-GCM encryption of contactable phone numbers */
  PHONE_ENC_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'PHONE_ENC_KEY must be 64 hex chars'),

  /** When true, OTP codes are returned in the API response and providers log instead of sending */
  DEV_MODE: bool.default('true'),
  OTP_TTL_SECONDS: z.coerce.number().default(300),

  // --- AI ---
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.0-flash'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),

  // --- WhatsApp Cloud API ---
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().default('wakago-verify'),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_API_VERSION: z.string().default('v21.0'),

  // --- Africa's Talking (SMS / USSD / OTP) ---
  AT_USERNAME: z.string().default('sandbox'),
  AT_API_KEY: z.string().optional(),
  AT_SENDER_ID: z.string().optional(),
  USSD_SHORTCODE: z.string().default('*347*925#'),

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
  RUN_SCHEDULERS: bool.default('true'),

  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const corsOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
