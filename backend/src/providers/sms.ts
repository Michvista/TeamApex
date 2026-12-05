import { env } from '../config/env.js';
import { fetchWithTimeout } from '../lib/http.js';
import { logger } from '../lib/logger.js';

export interface SendResult {
  ok: boolean;
  providerMsgId?: string;
  error?: string;
  mocked?: boolean;
}

const AT_BASE = () =>
  env.AT_USERNAME === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';

/** Africa's Talking SMS. Logs instead of sending when no API key is configured. */
export async function sendSms(to: string, message: string): Promise<SendResult> {
  if (!env.AT_API_KEY) {
    logger.info({ len: message.length }, '[sms:mock] would send SMS');
    return { ok: true, providerMsgId: `mock-sms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mocked: true };
  }
  const form = new URLSearchParams({ username: env.AT_USERNAME, to, message });
  if (env.AT_SENDER_ID) form.set('from', env.AT_SENDER_ID);
  try {
    const res = await fetchWithTimeout(`${AT_BASE()}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: env.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const json = (await res.json()) as {
      SMSMessageData?: { Recipients?: { status: string; messageId: string }[] };
    };
    const r = json.SMSMessageData?.Recipients?.[0];
    if (!res.ok || !r || !['Success', 'Sent', 'Queued'].includes(r.status)) {
      return { ok: false, error: r?.status ?? `HTTP ${res.status}` };
    }
    return { ok: true, providerMsgId: r.messageId };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** GSM-7 messages fit 160 chars; anything with non-GSM chars (Hausa/Yoruba/Igbo diacritics) is UCS-2 => 70. */
export function smsLimitFor(text: string): number {
  // eslint-disable-next-line no-control-regex
  const gsm = /^[\x0A\x0D\x20-\x7E£¥èéùìòÇØøÅå_ÆæßÉ¡ÄÖÑÜ§¿äöñüà]*$/;
  return gsm.test(text) ? 160 : 70;
}

/** Cut text to one SMS, respecting the 70-char UCS-2 limit when diacritics are present. */
export function fitSms(text: string): string {
  if (text.length <= smsLimitFor(text)) return text;
  // ellipsis is not GSM-7, so use "..." to keep a GSM message GSM
  const gsm = smsLimitFor(text) === 160;
  const limit = gsm ? 160 : 70;
  const cut = text.slice(0, limit - (gsm ? 3 : 1)).replace(/\s+\S*$/, '');
  return `${cut}${gsm ? '...' : '…'}`;
}
