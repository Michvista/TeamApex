/**
 * Provider webhooks: WhatsApp Cloud API, Africa's Talking USSD + SMS delivery.
 */
import { Router, type Request } from 'express';
import { env } from '../config/env.js';
import { hashPhone } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { sendWhatsAppText, verifyWebhookSignature } from '../providers/whatsapp.js';
import { updateChecklistItem } from '../services/buddy.js';
import { applyReceipt } from '../services/messaging.js';
import { describeStatus, getUnitStatus, recordTap, STATUS_LABELS, TAP_STATUSES } from '../services/tracker.js';
import { findUnitByDigits, handleUssd } from '../services/ussd.js';

export const webhookRouter = Router();

// ---- WhatsApp ----------------------------------------------------------------------
webhookRouter.get('/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(String(req.query['hub.challenge'] ?? ''));
  }
  res.sendStatus(403);
});

interface WaMessage {
  from: string;
  id: string;
  type: string;
  text?: { body: string };
  interactive?: { button_reply?: { id: string }; list_reply?: { id: string } };
  button?: { payload: string };
}
interface WaStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errors?: { title: string }[];
}

webhookRouter.post('/whatsapp', async (req: Request & { rawBody?: Buffer }, res) => {
  if (!verifyWebhookSignature(req.rawBody, req.header('x-hub-signature-256'))) return res.sendStatus(401);
  res.sendStatus(200); // ack fast; Meta retries on slow responses
  try {
    for (const entry of req.body?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        for (const s of (v.statuses ?? []) as WaStatus[]) await applyReceipt(s.id, s.status, s.errors?.[0]?.title);
        for (const m of (v.messages ?? []) as WaMessage[]) await handleInbound(m);
      }
    }
  } catch (e) {
    logger.error({ err: (e as Error).message }, 'whatsapp webhook processing failed');
  }
});

export async function handleInbound(m: WaMessage) {
  let phoneHash: string;
  try {
    phoneHash = hashPhone(`+${m.from}`);
  } catch {
    return;
  }
  const reply = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? '';
  const text = (m.text?.body ?? '').trim();

  // Checklist quick replies: CHK:<itemId>:done|escalate
  const chk = /^CHK:([^:]+):(done|escalate)$/.exec(reply);
  if (chk) {
    const buddy = await prisma.buddy.findUnique({ where: { phoneHash } });
    if (buddy) {
      await updateChecklistItem(buddy.id, chk[1]!, chk[2] as 'done' | 'escalate');
      await sendWhatsAppText(`+${m.from}`, chk[2] === 'done' ? 'Noted, thank you!' : 'A volunteer coordinator in your ward will reach out.');
    }
    return;
  }

  // Field reporters: reply 1-4 (or quick reply TRK:<status>) to submit a status tap
  const reporter = await prisma.fieldReporter.findUnique({ where: { phoneHash } });
  if (reporter) {
    const trk = /^TRK:(\w+)$/.exec(reply)?.[1];
    const status = trk && (TAP_STATUSES as string[]).includes(trk) ? (trk as (typeof TAP_STATUSES)[number]) : TAP_STATUSES[Number(text) - 1];
    if (status) {
      try {
        await recordTap(reporter, { status, channel: 'whatsapp', clientId: `wa:${m.id}` });
        await sendWhatsAppText(`+${m.from}`, `Recorded: ${STATUS_LABELS[status].pcm}. Thank you!`);
      } catch (e) {
        await sendWhatsAppText(`+${m.from}`, `Not recorded: ${(e as Error).message}`);
      }
    } else {
      await sendWhatsAppText(`+${m.from}`, `Reply with a number:\n${TAP_STATUSES.map((s, i) => `${i + 1}. ${STATUS_LABELS[s].pcm}`).join('\n')}`);
    }
    return;
  }

  // Anyone: "STATUS <PU code>"
  const st = /^status\s+(.+)$/i.exec(text);
  if (st) {
    const code = await findUnitByDigits(st[1]!);
    const v = code ? await getUnitStatus(code) : null;
    await sendWhatsAppText(`+${m.from}`, v ? describeStatus(v) : 'Polling unit not found. Send STATUS followed by the PU code on your PVC.');
    return;
  }

  await sendWhatsAppText(
    `+${m.from}`,
    `Welcome to Waka Go! To become a Buddy, register at ${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/join. To check a polling unit, send: STATUS <PU code>.`,
  );
}

// ---- Africa's Talking USSD -----------------------------------------------------------------
webhookRouter.post('/at/ussd', async (req, res) => {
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

// ---- Africa's Talking SMS delivery reports ---------------------------------------------------------
webhookRouter.post('/at/sms-delivery', async (req, res) => {
  const { id, status, failureReason } = req.body ?? {};
  if (id) {
    const map: Record<string, 'delivered' | 'failed' | 'sent'> = { Success: 'delivered', Failed: 'failed', Rejected: 'failed', Sent: 'sent', Buffered: 'sent', Submitted: 'sent' };
    const s = map[String(status)];
    if (s) await applyReceipt(String(id), s, failureReason ? String(failureReason) : undefined);
  }
  res.sendStatus(200);
});

