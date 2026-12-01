import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import type { SendResult } from './sms.js';

export interface QuickReply {
  id: string;
  title: string; // max 20 chars per WhatsApp rules
}

const configured = () => Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID);

async function post(payload: Record<string, unknown>): Promise<SendResult> {
  if (!configured()) {
    logger.info({ type: payload.type }, '[whatsapp:mock] would send WhatsApp message');
    return { ok: true, providerMsgId: `mock-wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mocked: true };
  }
  try {
    const res = await fetch(
      `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
      },
    );
    const json = (await res.json()) as { messages?: { id: string }[]; error?: { message: string } };
    if (!res.ok || !json.messages?.[0]) return { ok: false, error: json.error?.message ?? `HTTP ${res.status}` };
    return { ok: true, providerMsgId: json.messages[0].id };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const waTo = (e164: string) => e164.replace(/^\+/, '');

export function sendWhatsAppText(to: string, body: string) {
  return post({ to: waTo(to), type: 'text', text: { body, preview_url: false } });
}

/** Interactive message with up to 3 quick-reply buttons. */
export function sendWhatsAppButtons(to: string, body: string, buttons: QuickReply[]) {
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

/**
 * Pre-approved template message (required outside the 24h customer-care window).
 * Template names must match those approved in Meta Business Manager.
 */
export function sendWhatsAppTemplate(to: string, name: string, lang: string, params: string[]) {
  return post({
    to: waTo(to),
    type: 'template',
    template: {
      name,
      language: { code: lang },
      components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
    },
  });
}

export function sendWhatsAppAudio(to: string, link: string) {
  return post({ to: waTo(to), type: 'audio', audio: { link } });
}

export function sendWhatsAppVideo(to: string, link: string, caption?: string) {
  return post({ to: waTo(to), type: 'video', video: { link, caption } });
}

/** Validate X-Hub-Signature-256 on inbound webhooks. Skipped when no app secret is configured. */
export function verifyWebhookSignature(rawBody: Buffer | undefined, header: string | undefined): boolean {
  if (!env.WHATSAPP_APP_SECRET) return true;
  if (!rawBody || !header?.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET).update(rawBody).digest('hex');
  const got = header.slice(7);
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
