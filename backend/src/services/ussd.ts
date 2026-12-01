/**
 * USSD flows (Build Doc §8). Africa's Talking calls us once per step with the
 * full input so far in `text` ("6*1234*3*1"). Fully stateless: every step is
 * re-derived from `text`, so no session store is needed.
 *
 *   Voter/Buddy:  lang (1-5) > PU code > END last-known status
 *   Reporter:     6 > PIN > status (1-4) > confirm (1=yes) > END recorded
 */
import type { Language } from '@prisma/client';
import { hashPhone, verifyPin } from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { formatLocalTime } from '../lib/time.js';
import { STATUS_LABELS, TAP_STATUSES, getUnitStatus, recordTap } from './tracker.js';

const LANGS: Language[] = ['en', 'pcm', 'ha', 'yo', 'ig'];

const T: Record<Language, { enterPu: string; notFound: string; noUpdate: string; last: string; now: string }> = {
  en: { enterPu: 'Enter your polling unit code (numbers only):', notFound: 'Polling unit not found. Check the code on your PVC.', noUpdate: 'No update yet for', last: 'Last confirmed at', now: 'Status' },
  pcm: { enterPu: 'Put your PU code (only number):', notFound: 'We no see that PU. Check the code for your PVC.', noUpdate: 'No update yet for', last: 'Last confirm for', now: 'Status' },
  ha: { enterPu: 'Shigar da lambar rumfar zabe:', notFound: 'Ba a sami rumfar ba. Duba lambar PVC.', noUpdate: 'Babu labari tukuna', last: 'Na karshe', now: 'Hali' },
  yo: { enterPu: 'Te koodu ibudo idibo re:', notFound: 'A ko ri ibudo yi. Wo koodu lori PVC re.', noUpdate: 'Ko si iroyin sibe', last: 'Igbeyin', now: 'Ipo' },
  ig: { enterPu: 'Tinye koodu ebe ntuli aka gi:', notFound: 'Ahughi ebe ahu. Lee koodu na PVC gi.', noUpdate: 'Enweghi ozi', last: 'Ikpeazu', now: 'Onodu' },
};

const MAX_PIN_ATTEMPTS = 5;

export const con = (s: string) => `CON ${s}`;
export const end = (s: string) => `END ${s}`;

export async function findUnitByDigits(input: string) {
  const digits = input.replace(/\D/g, '');
  if (!digits) return null;
  const rows = await prisma.$queryRaw<{ inecPuCode: string }[]>`
    SELECT "inecPuCode" FROM "PollingUnit" WHERE regexp_replace("inecPuCode", '[^0-9]', '', 'g') = ${digits} LIMIT 1`;
  return rows[0]?.inecPuCode ?? null;
}

async function pinLocked(phoneHash: string) {
  return Number((await redis.get(`ussd:pinfail:${phoneHash}`)) ?? 0) >= MAX_PIN_ATTEMPTS;
}
async function pinFailed(phoneHash: string) {
  const k = `ussd:pinfail:${phoneHash}`;
  await redis.multi().incr(k).expire(k, 15 * 60).exec();
}

export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  text: string;
}

export async function handleUssd(req: UssdRequest, now = new Date()): Promise<string> {
  const parts = req.text === '' ? [] : req.text.split('*');

  if (parts.length === 0) {
    return con('Welcome to Waka Go\n1. English\n2. Pidgin\n3. Hausa\n4. Yoruba\n5. Igbo\n6. Field reporter');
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
    const v = await getUnitStatus(code, now, lang === 'en' ? 'en' : 'pcm');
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
    if (!reporter.verified) return end('Your reporter account is awaiting verification.');
    if (parts.length === 1) return con('Enter your PIN:');

    if (await pinLocked(phoneHash)) return end('Too many wrong PINs. Try again in 15 minutes.');
    if (!verifyPin(parts[1]!, reporter.pinHash)) {
      await pinFailed(phoneHash);
      return end('Wrong PIN.');
    }
    const menu = TAP_STATUSES.map((s, i) => `${i + 1}. ${STATUS_LABELS[s].pcm}`).join('\n');
    if (parts.length === 2) return con(`PU ${reporter.unit.inecPuCode}\n${reporter.unit.name}\n${menu}`);

    const status = TAP_STATUSES[Number(parts[2]) - 1];
    if (!status) return end('Invalid choice.');
    if (parts.length === 3) return con(`Confirm "${STATUS_LABELS[status].pcm}" for ${reporter.unit.name}?\n1. Yes\n2. No`);

    if (parts[3] !== '1') return end('Cancelled. Nothing was sent.');
    // sessionId+status makes AT retries of the final step idempotent
    await recordTap(reporter, { status, channel: 'ussd', clientId: `ussd:${req.sessionId}:${status}` }, now);
    return end(`Recorded: ${STATUS_LABELS[status].pcm} at ${formatLocalTime(now)}. Thank you!`);
  }

  return end('Invalid choice.');
}
