import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { fetchWithTimeout } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import type { SendResult } from './sms.js';
import { twilioConfigured, twilioDownloadMedia, twilioSendButtons, twilioSendMedia, twilioSendTemplate, twilioSendText } from './twilioWhatsapp.js';

export interface QuickReply {
  id: string;
  title: string; // max 20 chars per WhatsApp rules
}

const useTwilio = () => env.WHATSAPP_PROVIDER === 'twilio';
const metaConfigured = () => Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID);
export const whatsappConfigured = () => (useTwilio() ? twilioConfigured() : metaConfigured());

/** Neither provider configured: log instead of sending (local dev, staging without keys). */
function mock(type: string): WaSendResult {
  logger.info({ type }, '[whatsapp:mock] would send WhatsApp message');
  return { ok: true, providerMsgId: `mock-wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mocked: true };
}

/** Meta error codes meaning "outside the 24h window / re-engagement required". */
const REENGAGEMENT_CODES = new Set([131047, 131051]);

export interface WaSendResult extends SendResult {
  /** true when Meta refused a free-form message because the 24h window is closed */
  windowClosed?: boolean;
}

async function post(payload: Record<string, unknown>): Promise<WaSendResult> {
  if (!metaConfigured()) return mock(String(payload.type));
  try {
    const res = await fetchWithTimeout(
      `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
      },
    );
    const json = (await res.json()) as { messages?: { id: string }[]; error?: { message: string; code?: number } };
    if (!res.ok || !json.messages?.[0]) {
      return { ok: false, error: json.error?.message ?? `HTTP ${res.status}`, windowClosed: REENGAGEMENT_CODES.has(json.error?.code ?? -1) };
    }
    return { ok: true, providerMsgId: json.messages[0].id };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const waTo = (e164: string) => e164.replace(/^\+/, '');

/** Free-form text. Only allowed within 24h of the user's last inbound message. */
export function sendWhatsAppText(to: string, body: string) {
  if (useTwilio()) return twilioConfigured() ? twilioSendText(to, body) : Promise.resolve(mock('text'));
  return post({ to: waTo(to), type: 'text', text: { body, preview_url: false } });
}

/** Interactive message with up to 3 quick-reply buttons. Same 24h rule as text. */
export function sendWhatsAppButtons(to: string, body: string, buttons: QuickReply[]) {
  if (useTwilio()) return twilioConfigured() ? twilioSendButtons(to, body, buttons) : Promise.resolve(mock('interactive'));
  return post({
    to: waTo(to),
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })),
      },
    },
  });
}

/** Meta rejects template parameters containing newlines, tabs or 4+ consecutive spaces. */
export function sanitizeTemplateParam(v: string): string {
  return v.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1000) || '-';
}

/**
 * Pre-approved template message: the only kind Meta accepts outside the 24h
 * customer-service window. `buttonPayloads` fill the template's quick-reply
 * buttons in order (e.g. checklist Done / Need help).
 */
export function sendWhatsAppTemplate(to: string, name: string, languageCode: string, params: string[], buttonPayloads: string[] = [], fallbackText = '') {
  if (useTwilio()) {
    return twilioConfigured() ? twilioSendTemplate(to, name, languageCode, params.map(sanitizeTemplateParam), buttonPayloads, fallbackText) : Promise.resolve(mock('template'));
  }
  const components: Record<string, unknown>[] = [];
  if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text: sanitizeTemplateParam(text) })) });
  buttonPayloads.forEach((payload, index) =>
    components.push({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload }] }),
  );
  return post({ to: waTo(to), type: 'template', template: { name, language: { code: languageCode }, components } });
}

export function sendWhatsAppAudio(to: string, link: string) {
  if (useTwilio()) return twilioConfigured() ? twilioSendMedia(to, link) : Promise.resolve(mock('audio'));
  return post({ to: waTo(to), type: 'audio', audio: { link } });
}

export function sendWhatsAppVideo(to: string, link: string, caption?: string) {
  if (useTwilio()) return twilioConfigured() ? twilioSendMedia(to, link, caption) : Promise.resolve(mock('video'));
  return post({ to: waTo(to), type: 'video', video: { link, caption } });
}

/**
 * Validate X-Hub-Signature-256. Without an app secret this only passes outside
 * production (env.ts refuses to boot production without one).
 */
export function verifyWebhookSignature(rawBody: Buffer | undefined, header: string | undefined): boolean {
  if (!env.WHATSAPP_APP_SECRET) return env.NODE_ENV !== 'production';
  if (!rawBody || !header?.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET).update(rawBody).digest('hex');
  const got = header.slice(7);
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

/**
 * Download an inbound media item (e.g. a voice note). Never stored: transcribed in memory and dropped.
 * `mediaId` is a Meta media id, or with Twilio the message's MediaUrl.
 */
export async function downloadWhatsAppMedia(mediaId: string): Promise<{ data: Buffer; mimeType: string }> {
  if (!whatsappConfigured()) throw new Error('WhatsApp is not configured');
  if (useTwilio()) return twilioDownloadMedia(mediaId);
  const auth = { Authorization: `Bearer ${env.WHATSAPP_TOKEN}` };
  const meta = await fetchWithTimeout(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${encodeURIComponent(mediaId)}`, { headers: auth });
  if (!meta.ok) throw new Error(`media lookup HTTP ${meta.status}`);
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url) throw new Error('media has no url');
  if ((info.file_size ?? 0) > MAX_MEDIA_BYTES) throw new Error('media too large');
  const res = await fetchWithTimeout(info.url, { headers: auth });
  if (!res.ok) throw new Error(`media download HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_MEDIA_BYTES) throw new Error('media too large');
  return { data, mimeType: info.mime_type ?? res.headers.get('content-type') ?? 'audio/ogg' };
}
