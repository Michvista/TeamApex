import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError, badRequest } from '../lib/errors.js';
import { hashPhone, normalizePhone, randomDigits } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { sendSms } from '../providers/sms.js';
import { TEMPLATES, fill } from './templates.js';

const MAX_SENDS_PER_WINDOW = 3;
const MAX_VERIFY_ATTEMPTS = 5;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Global daily OTP SMS ceiling: rotating phone numbers cannot run up the SMS bill. */
async function takeDailyBudget() {
  const k = `otp:budget:${new Date().toISOString().slice(0, 10)}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 2 * 86400);
  if (n > env.OTP_DAILY_BUDGET) {
    if (n === env.OTP_DAILY_BUDGET + 1) logger.error({ budget: env.OTP_DAILY_BUDGET }, 'daily OTP budget exhausted');
    throw new HttpError(429, 'Verification is temporarily unavailable. Please try again later.', 'rate_limited');
  }
}

export async function requestOtp(rawPhone: string): Promise<{ sent: true; devCode?: string }> {
  let phone: string;
  try {
    phone = normalizePhone(rawPhone);
  } catch {
    throw badRequest('Invalid Nigerian phone number');
  }
  const ph = hashPhone(phone);
  const rl = `otp:rl:${ph}`;
  const sends = await redis.incr(rl);
  if (sends === 1) await redis.expire(rl, 600);
  if (sends > MAX_SENDS_PER_WINDOW) throw new HttpError(429, 'Too many codes requested. Try again in 10 minutes.', 'rate_limited');
  await takeDailyBudget();

  const code = randomDigits(6);
  await redis.set(`otp:${ph}`, JSON.stringify({ h: sha(code), n: 0 }), 'EX', env.OTP_TTL_SECONDS);
  await sendSms(phone, fill(TEMPLATES.otp.en.sms, { code }));
  return env.DEV_MODE ? { sent: true, devCode: code } : { sent: true };
}

/** Returns the phone hash on success; throws otherwise. Codes are single-use. */
export async function verifyOtp(rawPhone: string, code: string): Promise<string> {
  let ph: string;
  try {
    ph = hashPhone(rawPhone);
  } catch {
    throw badRequest('Invalid Nigerian phone number');
  }
  const key = `otp:${ph}`;
  const raw = await redis.get(key);
  if (!raw) throw badRequest('Code expired or not requested');
  const st = JSON.parse(raw) as { h: string; n: number };
  if (st.n >= MAX_VERIFY_ATTEMPTS) {
    await redis.del(key);
    throw new HttpError(429, 'Too many attempts. Request a new code.', 'rate_limited');
  }
  const ok = crypto.timingSafeEqual(Buffer.from(sha(code)), Buffer.from(st.h));
  if (!ok) {
    const ttl = await redis.ttl(key);
    await redis.set(key, JSON.stringify({ ...st, n: st.n + 1 }), 'EX', Math.max(ttl, 1));
    throw badRequest('Incorrect code');
  }
  await redis.del(key);
  return ph;
}
