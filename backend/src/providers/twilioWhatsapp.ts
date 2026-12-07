/**
 * WhatsApp through Twilio (WHATSAPP_PROVIDER=twilio).
 *
 * Works with Twilio's WhatsApp sandbox straight away (each tester first sends the sandbox's
 * "join <word>" message), and with a Twilio-registered WhatsApp sender later.
 *
 * Differences from Meta's Cloud API that this file hides from the rest of the app:
 *  - Buttons: free-form quick replies need pre-built Twilio Content templates, so buttons are sent
 *    as numbered options ("Reply 1 for Done") and the choice is remembered for 24 h. A reply of
 *    "1" (or a Content-template button whose id is "1") comes back as the original button id.
 *  - Templates: an approved Content template is used when TWILIO_CONTENT_SIDS names one for that
 *    template; otherwise the message goes as plain text, which Twilio accepts inside the 24 h window
 *    and in the sandbox. Outside the window Twilio refuses it (63016) and the SMS fallback takes over.
 *  - Webhooks are form-encoded and signed with X-Twilio-Signature (HMAC-SHA1 with the auth token).
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { hashPhone } from '../lib/crypto.js';
import { fetchWithTimeout } from '../lib/http.js';
import { redis } from '../lib/redis.js';
import type { QuickReply, WaSendResult } from './whatsapp.js';

/** Twilio error codes meaning "outside the 24h window, use an approved template". */
const WINDOW_CODES = new Set([63016]);
const BUTTONS_TTL_SECONDS = 24 * 3600;
const buttonsKey = (e164: string) => `wa:btn:${hashPhone(e164)}`;

export const twilioConfigured = () => Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_WHATSAPP_FROM);

const basicAuth = () => `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`;
const wa = (e164: string) => `whatsapp:${e164.startsWith('+') ? e164 : `+${e164}`}`;
const statusCallback = () => `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/webhooks/twilio/whatsapp/status`;

function contentSids(): Record<string, string> {
  try {
    return JSON.parse(env.TWILIO_CONTENT_SIDS) as Record<string, string>;
  } catch {
    return {};
  }
}

async function send(to: string, fields: Record<string, string>): Promise<WaSendResult> {
  const form = new URLSearchParams({ From: wa(env.TWILIO_WHATSAPP_FROM!), To: wa(to), StatusCallback: statusCallback(), ...fields });
  try {
    const res = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const json = (await res.json()) as { sid?: string; code?: number; message?: string; error_code?: number | null; error_message?: string | null };
    if (!res.ok || !json.sid) return { ok: false, error: json.message ?? `HTTP ${res.status}`, windowClosed: WINDOW_CODES.has(json.code ?? -1) };
    return { ok: true, providerMsgId: json.sid };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

async function rememberButtons(to: string, ids: string[]) {
  if (ids.length) await redis.set(buttonsKey(to), JSON.stringify(ids), 'EX', BUTTONS_TTL_SECONDS);
}

/** The button id behind a numbered reply ("1", "2"...) to the last buttons we sent this number, if any. */
export async function resolveNumberedReply(e164: string, reply: string): Promise<string | null> {
  const n = /^\s*(\d)\s*$/.exec(reply)?.[1];
  if (!n) return null;
  const raw = await redis.get(buttonsKey(e164));
  if (!raw) return null;
  const id = (JSON.parse(raw) as string[])[Number(n) - 1];
  if (id) await redis.del(buttonsKey(e164));
  return id ?? null;
}

export function numberedOptions(body: string, buttons: QuickReply[]): string {
  return `${body}\n\n${buttons.map((b, i) => `Reply ${i + 1}: ${b.title}`).join('\n')}`;
}

export const twilioSendText = (to: string, body: string) => send(to, { Body: body });

export async function twilioSendButtons(to: string, body: string, buttons: QuickReply[]) {
  const r = await send(to, { Body: numberedOptions(body, buttons.slice(0, 3)) });
  if (r.ok) await rememberButtons(to, buttons.slice(0, 3).map((b) => b.id));
  return r;
}

/**
 * Approved Content template if one is configured, else the rendered text. Button payloads are
 * remembered either way, so a Content template's quick replies should use the ids "1", "2"...
 */
export async function twilioSendTemplate(to: string, name: string, languageCode: string, params: string[], buttonPayloads: string[], fallbackText: string) {
  const sids = contentSids();
  const sid = sids[`${name}:${languageCode}`] ?? sids[name];
  const r = sid
    ? await send(to, { ContentSid: sid, ContentVariables: JSON.stringify(Object.fromEntries(params.map((p, i) => [String(i + 1), p]))) })
    : await send(to, { Body: buttonPayloads.length ? numberedOptions(fallbackText, buttonPayloads.map((id, i) => ({ id, title: i === 0 ? 'Done' : 'Need help' }))) : fallbackText });
  if (r.ok) await rememberButtons(to, buttonPayloads);
  return r;
}

export const twilioSendMedia = (to: string, link: string, caption?: string) => send(to, { MediaUrl: link, ...(caption ? { Body: caption } : {}) });

/** X-Twilio-Signature: base64 HMAC-SHA1 of the full URL followed by each POST param (sorted by name) as name+value. */
export function verifyTwilioSignature(url: string, params: Record<string, string>, header: string | undefined): boolean {
  if (!env.TWILIO_AUTH_TOKEN) return env.NODE_ENV !== 'production';
  if (!header) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = crypto.createHmac('sha1', env.TWILIO_AUTH_TOKEN).update(data).digest('base64');
  return header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

export async function twilioDownloadMedia(mediaUrl: string): Promise<{ data: Buffer; mimeType: string }> {
  if (!/^https:\/\/api\.twilio\.com\//.test(mediaUrl)) throw new Error('unexpected media host');
  const res = await fetchWithTimeout(mediaUrl, { headers: { Authorization: basicAuth() } });
  if (!res.ok) throw new Error(`media download HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_MEDIA_BYTES) throw new Error('media too large');
  return { data, mimeType: res.headers.get('content-type') ?? 'audio/ogg' };
}
