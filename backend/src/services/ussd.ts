/**
 * USSD flows (Build Doc §8). Africa's Talking calls us once per step with the
 * full input so far in `text` ("6*123456*3*1"). Fully stateless: every step is
 * re-derived from `text`, so no session store is needed.
 *
 *   Voter/Buddy:  lang (1-5) > PU code > END last-known status (in that language)
 *   Reporter:     6 > PIN > status (1-4) > confirm (1=yes) > END recorded
 *   Rider exit:   7 > release code > END pairing ended
 *
 * PIN protection: 5 wrong PINs per phone in 15 minutes pauses that phone, and
 * 10 consecutive wrong PINs lock the reporter account until staff reset the PIN.
 * The PIN is re-verified at every step (AT resends it in `text`).
 */
import type { Language } from '@prisma/client';
import crypto from 'node:crypto';
import { hashPhone, verifyPinAsync } from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { formatLocalTime } from '../lib/time.js';
import { dissolveByReleaseCode } from './buddy.js';
import { STATUS_LABELS, TAP_STATUSES, getUnitStatus, recordTap } from './tracker.js';

const LANGS: Language[] = ['en', 'pcm', 'ha', 'yo', 'ig'];

const T: Record<Language, { enterPu: string; notFound: string; noUpdate: string; last: string; now: string }> = {
  en: { enterPu: 'Enter your polling unit code (numbers only):', notFound: 'Polling unit not found. Check the code on your PVC.', noUpdate: 'No update yet for', last: 'Last confirmed at', now: 'Status' },
  pcm: { enterPu: 'Put your PU code (only number):', notFound: 'We no see that PU. Check the code for your PVC.', noUpdate: 'No update yet for', last: 'Last confirm for', now: 'Status' },
  ha: { enterPu: 'Shigar da lambar rumfar zabe:', notFound: 'Ba a sami rumfar ba. Duba lambar PVC.', noUpdate: 'Babu labari tukuna', last: 'Na karshe', now: 'Hali' },
  yo: { enterPu: 'Te koodu ibudo idibo re:', notFound: 'A ko ri ibudo yi. Wo koodu lori PVC re.', noUpdate: 'Ko si iroyin sibe', last: 'Igbeyin', now: 'Ipo' },
  ig: { enterPu: 'Tinye koodu ebe ntuli aka gi:', notFound: 'Ahughi ebe ahu. Lee koodu na PVC gi.', noUpdate: 'Enweghi ozi', last: 'Ikpeazu', now: 'Onodu' },
};

export const PHONE_PIN_WINDOW_MAX = 5;
export const ACCOUNT_LOCK_AFTER = 10;

export const con = (s: string) => `CON ${s}`;
export const end = (s: string) => `END ${s}`;

export const puDigits = (code: string) => code.replace(/\D/g, '');

/** Indexed lookup by the digits of the PU code (no table scan). */
export async function findUnitByDigits(input: string) {
  const digits = puDigits(input);
  if (!digits) return null;
  const u = await prisma.pollingUnit.findFirst({ where: { puDigits: digits }, select: { inecPuCode: true } });
  return u?.inecPuCode ?? null;
}

async function phonePaused(phoneHash: string) {
  return Number((await redis.get(`ussd:pinfail:${phoneHash}`)) ?? 0) >= PHONE_PIN_WINDOW_MAX;
}

export type PinCheck = 'ok' | 'wrong' | 'locked' | 'paused';

/** Shared by USSD and the WhatsApp reporter unlock. */
/**
 * USSD re-sends the PIN on every step of a session. After the first correct
 * check we remember it for the session (keyed to the PIN hash, so a PIN reset
 * invalidates it), so later steps skip the ~50 ms scrypt.
 */
const SESSION_PIN_TTL = 180;
const sessionPinKey = (sessionId: string, reporterId: string) => `ussd:pinok:${sessionId}:${reporterId}`;
const sessionPinValue = (pin: string, pinHash: string) => crypto.createHash('sha256').update(`${pin}:${pinHash}`).digest('hex');

export async function checkReporterPin(
  reporter: { id: string; pinHash: string; lockedAt: Date | null; phoneHash: string },
  pin: string,
  sessionId?: string,
): Promise<PinCheck> {
  if (reporter.lockedAt) return 'locked';
  if (sessionId && (await redis.get(sessionPinKey(sessionId, reporter.id))) === sessionPinValue(pin, reporter.pinHash)) return 'ok';
  if (await phonePaused(reporter.phoneHash)) return 'paused';
  if (await verifyPinAsync(pin, reporter.pinHash)) {
    if (sessionId) await redis.set(sessionPinKey(sessionId, reporter.id), sessionPinValue(pin, reporter.pinHash), 'EX', SESSION_PIN_TTL);
    await prisma.fieldReporter.updateMany({ where: { id: reporter.id, pinFailures: { gt: 0 } }, data: { pinFailures: 0 } });
    return 'ok';
  }
  const k = `ussd:pinfail:${reporter.phoneHash}`;
  await redis.multi().incr(k).expire(k, 15 * 60).exec();
  const r = await prisma.fieldReporter.update({ where: { id: reporter.id }, data: { pinFailures: { increment: 1 } } });
  if (r.pinFailures >= ACCOUNT_LOCK_AFTER) {
    await prisma.fieldReporter.update({ where: { id: reporter.id }, data: { lockedAt: new Date() } });
    return 'locked';
  }
  return 'wrong';
}

const PIN_MESSAGES: Record<Exclude<PinCheck, 'ok'>, string> = {
  wrong: 'Wrong PIN.',
  paused: 'Too many wrong PINs. Try again in 15 minutes.',
  locked: 'Account locked after too many wrong PINs. Ask your coordinator to reset your PIN.',
};

export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  text: string;
}

export async function handleUssd(req: UssdRequest, now = new Date()): Promise<string> {
  const parts = req.text === '' ? [] : req.text.split('*');

  if (parts.length === 0) {
    return con('Welcome to Waka Go\n1. English\n2. Pidgin\n3. Hausa\n4. Yoruba\n5. Igbo\n6. Field reporter\n7. Stop being a Rider');
  }

  const first = parts[0];
  // ---- voter / Buddy: check status --------------------------------------------
  const langIdx = Number(first) - 1;
  if (langIdx >= 0 && langIdx < LANGS.length) {
    const lang = LANGS[langIdx]!;
    const t = T[lang];
    if (parts.length === 1) return con(t.enterPu);
    const code = await findUnitByDigits(parts[1]!);
    if (!code) return end(t.notFound);
    const v = await getUnitStatus(code, now, lang);
    if (!v) return end(t.notFound);
    if (!v.lastConfirmedAt) return end(`${t.noUpdate} ${v.name}.`);
    const at = formatLocalTime(new Date(v.lastConfirmedAt));
    return end(v.stale ? `${v.name}\n${t.last} ${at}: ${v.label}` : `${v.name}\n${t.now}: ${v.label} (${at})`);
  }

  // ---- field reporter: submit a status tap ---------------------------------------
  if (first === '6') {
    let phoneHash: string;
    try {
      phoneHash = hashPhone(req.phoneNumber);
    } catch {
      return end('Unsupported phone number.');
    }
    const reporter = await prisma.fieldReporter.findUnique({ where: { phoneHash }, include: { unit: true } });
    if (!reporter) return end('This number is not registered as a field reporter.');
    if (reporter.lockedAt) return end(PIN_MESSAGES.locked);
    if (parts.length === 1) return con('Enter your PIN:');

    const pin = await checkReporterPin(reporter, parts[1]!, req.sessionId);
    if (pin !== 'ok') return end(PIN_MESSAGES[pin]);
    // account state is only revealed after the right PIN, so a borrowed phone learns nothing
    if (!reporter.verified) return end('Your reporter account is awaiting verification by INEC or a CSO.');
    const menu = TAP_STATUSES.map((s, i) => `${i + 1}. ${STATUS_LABELS[s].pcm}`).join('\n');
    if (parts.length === 2) return con(`PU ${reporter.unit.inecPuCode}\n${reporter.unit.name}\n${menu}`);

    const status = TAP_STATUSES[Number(parts[2]) - 1];
    if (!status) return end('Invalid choice.');
    if (parts.length === 3) return con(`Confirm "${STATUS_LABELS[status].pcm}" for ${reporter.unit.name}?\n1. Yes\n2. No`);

    if (parts[3] !== '1') return end('Cancelled. Nothing was sent.');
    try {
      // sessionId+status makes AT retries of the final step idempotent
      await recordTap(reporter, { status, channel: 'ussd', clientId: `ussd:${req.sessionId}:${status}` }, now);
    } catch (e) {
      return end(`Not recorded: ${(e as Error).message}`);
    }
    return end(`Recorded: ${STATUS_LABELS[status].pcm} at ${formatLocalTime(now)}. Thank you!`);
  }

  // ---- Rider ends the pairing ------------------------------------------------------
  if (first === '7') {
    if (parts.length === 1) return con('Enter the release code your Buddy gave you:');
    const k = `ussd:release:${req.phoneNumber}`;
    const tries = await redis.incr(k);
    if (tries === 1) await redis.expire(k, 3600);
    if (tries > 5) return end('Too many attempts. Try again later or call your ward coordinator.');
    const r = await dissolveByReleaseCode(parts[1]!);
    return end(r ? 'Done. You are no longer paired with your Buddy, and your name has been removed.' : 'Code not found.');
  }

  return end('Invalid choice.');
}
