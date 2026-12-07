import crypto from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Normalise a Nigerian phone number to E.164 (+234XXXXXXXXXX).
 * Accepts 080..., 23480..., +23480..., 80...
 */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  let d = digits.startsWith('+') ? digits.slice(1) : digits;
  if (d.startsWith('234')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  if (!/^[789]\d{9}$/.test(d)) throw new Error('Invalid Nigerian phone number');
  return `+234${d}`;
}

/**
 * Keyed SHA-256 (HMAC) of the normalised number. A bare SHA-256 of a phone
 * number is trivially reversible by enumeration, so we pepper it.
 */
export function hashPhone(raw: string): string {
  return crypto.createHmac('sha256', env.PHONE_HASH_PEPPER).update(normalizePhone(raw)).digest('hex');
}

const ENC_KEY = /^[0-9a-fA-F]{64}$/.test(env.PHONE_ENC_KEY)
  ? Buffer.from(env.PHONE_ENC_KEY, 'hex')
  : crypto.createHash('sha256').update(env.PHONE_ENC_KEY, 'utf8').digest();
const key = () => ENC_KEY;

/** AES-256-GCM. Output: base64(iv|tag|ciphertext) */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

export function decrypt(payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export const encryptPhone = (raw: string) => encrypt(normalizePhone(raw));

/** scrypt-based PIN hash: "salt:hash" */
export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

const scryptAsync = (pin: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => crypto.scrypt(pin, salt, 32, (err, key) => (err ? reject(err) : resolve(key))));

/** Same as verifyPin, but runs scrypt on the libuv thread pool so it never blocks the event loop. */
export async function verifyPinAsync(pin: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = await scryptAsync(pin, salt);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

/** Synchronous check: blocks the event loop for ~50 ms. Request paths use verifyPinAsync. */
export function verifyPin(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(pin, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function randomDigits(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += crypto.randomInt(0, 10).toString();
  return s;
}
