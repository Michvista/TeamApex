/**
 * Provider webhooks: WhatsApp Cloud API, Africa's Talking USSD + SMS delivery.
 *
 * WhatsApp: X-Hub-Signature-256 verified (mandatory in production), then the
 * payload is queued and acknowledged; the worker processes it, so a crash
 * never loses an inbound message.
 *
 * Africa's Talking: the callback URL carries a secret token
 * (/webhooks/at/<AT_WEBHOOK_TOKEN>/ussd), optionally plus an IP allowlist.
 */
import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { hashPhone } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { groqConfigured, transcribe } from '../providers/groq.js';
import { resolveNumberedReply, verifyTwilioSignature } from '../providers/twilioWhatsapp.js';
import { downloadWhatsAppMedia, sendWhatsAppText, verifyWebhookSignature, whatsappConfigured } from '../providers/whatsapp.js';
import { enqueueInbound } from '../queues/index.js';
import { updateChecklistItem } from '../services/buddy.js';
import { renderTemplate } from '../services/nudgeEngine.js';
import { applyReceipt, touchInbound } from '../services/messaging.js';
import { describeStatus, getUnitStatus, recordTap, STATUS_LABELS, TAP_STATUSES } from '../services/tracker.js';
import { checkReporterPin, findUnitByDigits, handleUssd } from '../services/ussd.js';

export const webhookRouter = Router();

// ---- WhatsApp ----------------------------------------------------------------------
webhookRouter.get('/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(String(req.query['hub.challenge'] ?? ''));
  }
  res.sendStatus(403);
});

export interface WaMessage {
  from: string;
  id: string;
  type: string;
  timestamp?: string;
  text?: { body: string };
  interactive?: { button_reply?: { id: string }; list_reply?: { id: string } };
  button?: { payload: string };
  /** Meta media id, or with Twilio the MediaUrl */
  audio?: { id: string; mime_type?: string; voice?: boolean };
}
interface WaStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errors?: { title: string }[];
}

webhookRouter.post('/whatsapp', async (req: Request & { rawBody?: Buffer }, res) => {
  if (!verifyWebhookSignature(req.rawBody, req.header('x-hub-signature-256'))) return res.sendStatus(401);
  // queue first, ack second: Meta retries if we fail before the 200, and the worker retries after it
  for (const entry of req.body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      for (const s of (v.statuses ?? []) as WaStatus[]) await enqueueInbound({ kind: 'status', status: s });
      for (const m of (v.messages ?? []) as WaMessage[]) await enqueueInbound({ kind: 'message', message: m });
    }
  }
  res.sendStatus(200);
});

// ---- WhatsApp via Twilio (WHATSAPP_PROVIDER=twilio) ----------------------------------------
/** Twilio signs the exact public URL it called, so rebuild it from PUBLIC_BASE_URL. */
const twilioUrl = (req: Request) => `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}${req.originalUrl}`;
const twilioOk = (req: Request) => verifyTwilioSignature(twilioUrl(req), req.body ?? {}, req.header('x-twilio-signature'));

/** Twilio's form fields → the Meta-shaped message the rest of the app handles. */
export function fromTwilio(b: Record<string, string>): WaMessage | null {
  const from = (b.From ?? '').replace(/^whatsapp:\+?/, '');
  if (!/^\d{8,15}$/.test(from) || !b.MessageSid) return null;
  const mime = b.MediaContentType0 ?? '';
  const isAudio = Number(b.NumMedia ?? 0) > 0 && mime.startsWith('audio/') && !!b.MediaUrl0;
  return {
    from,
    id: b.MessageSid,
    type: isAudio ? 'audio' : b.ButtonPayload ? 'button' : 'text',
    timestamp: String(Math.floor(Date.now() / 1000)),
    text: { body: b.Body ?? '' },
    ...(b.ButtonPayload ? { button: { payload: b.ButtonPayload } } : {}),
    ...(isAudio ? { audio: { id: b.MediaUrl0!, mime_type: mime, voice: true } } : {}),
  };
}

const TWILIO_STATUS: Record<string, WaStatus['status'] | undefined> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed', undelivered: 'failed' };

webhookRouter.post('/twilio/whatsapp', async (req, res) => {
  if (!twilioOk(req)) return res.sendStatus(401);
  const m = fromTwilio(req.body ?? {});
  if (m) await enqueueInbound({ kind: 'message', message: m });
  res.type('text/xml').send('<Response/>'); // empty TwiML: replies are sent through the API
});

webhookRouter.post('/twilio/whatsapp/status', async (req, res) => {
  if (!twilioOk(req)) return res.sendStatus(401);
  const b = (req.body ?? {}) as Record<string, string>;
  const status = TWILIO_STATUS[b.MessageStatus ?? ''];
  if (status && b.MessageSid) await enqueueInbound({ kind: 'status', status: { id: b.MessageSid, status, errors: b.ErrorCode ? [{ title: `Twilio ${b.ErrorCode}` }] : undefined } });
  res.sendStatus(204);
});

/** Worker entry point for queued WhatsApp webhook items. */
export async function processInbound(item: { kind: 'status'; status: WaStatus } | { kind: 'message'; message: WaMessage }) {
  if (item.kind === 'status') return applyReceipt(item.status.id, item.status.status, item.status.errors?.[0]?.title);
  return handleInbound(item.message);
}

/** A reporter unlocks WhatsApp tapping by sending "PIN <pin>"; the unlock lasts 12 hours. */
const UNLOCK_SECONDS = 12 * 3600;
const unlockKey = (reporterId: string) => `wa:unlocked:${reporterId}`;

/** Spoken numbers a reporter might say instead of typing 1-4 ("one", "two"...). */
const SPOKEN_NUMBERS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', okan: '1', meji: '2', meta: '3', merin: '4', daya: '1', 'ɗaya': '1', biyu: '2', uku: '3', hudu: '4', otu: '1', abuo: '2', ato: '3', ano: '4' };

export function normaliseTranscript(t: string): string {
  const s = t.trim().replace(/[.!?,]+$/g, '').trim();
  const n = SPOKEN_NUMBERS[s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')];
  if (n) return n;
  // "PIN one two three four five six" / "status 04 15 13 001" -> keep the digits together
  return s.replace(/(\d)[\s-]+(?=\d)/g, '$1');
}

async function voiceNoteText(mediaId: string, phoneHash: string): Promise<string | null> {
  if (!env.VOICE_NOTES_ENABLED || !groqConfigured() || !whatsappConfigured()) return null;
  try {
    const buddy = await prisma.buddy.findUnique({ where: { phoneHash }, select: { languagePref: true } });
    const { data, mimeType } = await downloadWhatsAppMedia(mediaId);
    const t = await transcribe(data, mimeType, buddy?.languagePref);
    return t ? normaliseTranscript(t) : null;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'voice note transcription failed');
    return null;
  }
}

export async function handleInbound(m: WaMessage) {
  let phoneHash: string;
  try {
    phoneHash = hashPhone(`+${m.from}`);
  } catch {
    return;
  }
  const to = `+${m.from}`;
  // any inbound message opens the 24h free-form window for that Buddy
  await touchInbound(phoneHash, m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date());

  let reply = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? '';
  let text = (m.text?.body ?? '').trim();

  // Voice notes: transcribe (Groq Whisper) and treat the transcript like a typed message.
  if (m.type === 'audio' && m.audio?.id) {
    const heard = await voiceNoteText(m.audio.id, phoneHash);
    if (!heard) {
      await sendWhatsAppText(to, "Sorry, we could not understand the voice note. Please type your message or use the buttons.");
      return;
    }
    text = heard;
  }

  // Twilio: buttons are numbered options (or Content-template buttons with ids "1", "2"...)
  if (env.WHATSAPP_PROVIDER === 'twilio' && (/^\d$/.test(reply) || (!reply && /^\s*\d\s*$/.test(text)))) {
    const id = await resolveNumberedReply(to, reply || text);
    if (id) reply = id;
  }

  // Checklist quick replies: CHK:<itemId>:done|escalate (free-form buttons and template buttons)
  const chk = /^CHK:([^:]+):(done|escalate)$/.exec(reply);
  if (chk) {
    const buddy = await prisma.buddy.findUnique({ where: { phoneHash } });
    if (buddy) {
      await updateChecklistItem(buddy.id, chk[1]!, chk[2] as 'done' | 'escalate');
      await sendWhatsAppText(to, chk[2] === 'done' ? 'Noted, thank you!' : 'A volunteer coordinator in your ward will reach out.');
    }
    return;
  }

  // Field reporters: "PIN 123456" unlocks; then reply 1-4 to submit a status tap
  const reporter = await prisma.fieldReporter.findUnique({ where: { phoneHash } });
  if (reporter) {
    const pinMsg = /^pin\s+(\d{4,8})$/i.exec(text);
    if (pinMsg) {
      const r = await checkReporterPin(reporter, pinMsg[1]!);
      if (r === 'ok') await redis.set(unlockKey(reporter.id), '1', 'EX', UNLOCK_SECONDS);
      await sendWhatsAppText(
        to,
        r === 'ok'
          ? `Unlocked for 12 hours. Reply with a number:\n${TAP_STATUSES.map((s, i) => `${i + 1}. ${STATUS_LABELS[s].pcm}`).join('\n')}`
          : r === 'locked'
            ? 'Account locked. Ask your coordinator to reset your PIN.'
            : 'Wrong PIN.',
      );
      return;
    }
    if (!(await redis.get(unlockKey(reporter.id)))) {
      await sendWhatsAppText(to, 'Send "PIN" followed by your reporter PIN to start, e.g. PIN 123456.');
      return;
    }
    const trk = /^TRK:(\w+)$/.exec(reply)?.[1];
    const status = trk && (TAP_STATUSES as string[]).includes(trk) ? (trk as (typeof TAP_STATUSES)[number]) : TAP_STATUSES[Number(text) - 1];
    if (status) {
      try {
        await recordTap(reporter, { status, channel: 'whatsapp', clientId: `wa:${m.id}` });
        await sendWhatsAppText(to, `Recorded: ${STATUS_LABELS[status].pcm}. Thank you!`);
      } catch (e) {
        await sendWhatsAppText(to, `Not recorded: ${(e as Error).message}`);
      }
    } else {
      await sendWhatsAppText(to, `Reply with a number:\n${TAP_STATUSES.map((s, i) => `${i + 1}. ${STATUS_LABELS[s].pcm}`).join('\n')}`);
    }
    return;
  }

  // Anyone: "STATUS <PU code>"
  const st = /^status\s+(.+)$/i.exec(text);
  if (st) {
    const code = await findUnitByDigits(st[1]!);
    const v = code ? await getUnitStatus(code) : null;
    await sendWhatsAppText(to, v ? describeStatus(v) : 'Polling unit not found. Send STATUS followed by the PU code on your PVC.');
    return;
  }

  // Buddies: HELP explains how Waka Go works; anything else gets a short hint
  const buddy = await prisma.buddy.findUnique({ where: { phoneHash }, select: { languagePref: true, active: true } });
  if (buddy?.active) {
    if (/^(help|menu|info|start|hi|hello)\b/i.test(text)) await sendWhatsAppText(to, renderTemplate('welcome', buddy.languagePref, 'whatsapp', {}));
    else await sendWhatsAppText(to, 'Send HELP to see how Waka Go works, or STATUS followed by a polling unit code (it is on the PVC).');
    return;
  }

  const signUp = env.WEB_APP_URL ? `sign up at ${env.WEB_APP_URL}` : 'sign up in the Waka Go app';
  await sendWhatsAppText(
    to,
    `Welcome to Waka Go! We help people bring a parent, neighbour or friend to vote. To become a Buddy, ${signUp}. To check a polling unit, send STATUS followed by the code on the PVC.`,
  );
}

// ---- Africa's Talking ------------------------------------------------------------------
const allowedIps = () => (env.AT_ALLOWED_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Token in the URL path (+ optional IP allowlist). Unconfigured only outside production. */
export function requireAtAuth(req: Request, res: Response, next: NextFunction) {
  const token = String(req.params.token ?? '');
  const expected = env.AT_WEBHOOK_TOKEN;
  const tokenOk = expected
    ? token.length === expected.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
    : env.NODE_ENV !== 'production';
  const ips = allowedIps();
  const ip = (req.ip ?? '').replace(/^::ffff:/, '');
  if (!tokenOk || (ips.length && !ips.includes(ip))) {
    logger.warn({ ip }, "rejected unauthenticated Africa's Talking callback");
    return res.sendStatus(403);
  }
  next();
}

webhookRouter.post('/at/:token/ussd', requireAtAuth, async (req, res) => {
  const { sessionId = '', phoneNumber = '', text = '' } = req.body ?? {};
  let out: string;
  try {
    out = await handleUssd({ sessionId: String(sessionId), phoneNumber: String(phoneNumber), text: String(text) });
  } catch (e) {
    logger.error({ err: (e as Error).message }, 'ussd failure');
    out = 'END Service busy. Please try again.';
  }
  res.type('text/plain').send(out);
});

webhookRouter.post('/at/:token/sms-delivery', requireAtAuth, async (req, res) => {
  const { id, status, failureReason } = req.body ?? {};
  if (id) {
    const map: Record<string, 'delivered' | 'failed' | 'sent'> = { Success: 'delivered', Failed: 'failed', Rejected: 'failed', Sent: 'sent', Buffered: 'sent', Submitted: 'sent' };
    const s = map[String(status)];
    if (s) await applyReceipt(String(id), s, failureReason ? String(failureReason) : undefined);
  }
  res.sendStatus(200);
});
