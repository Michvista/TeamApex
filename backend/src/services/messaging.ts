/**
 * Delivery to Buddies: WhatsApp first, SMS fallback after 10 minutes if not
 * delivered (or immediately if WhatsApp send fails). Every message is a Nudge
 * row whose state is updated from provider delivery receipts.
 */
import type { Nudge } from '@prisma/client';
import { env } from '../config/env.js';
import { decrypt } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { sendSms } from '../providers/sms.js';
import { sendWhatsAppButtons, sendWhatsAppText } from '../providers/whatsapp.js';
import { enqueueSmsFallback, type DeliverJob } from '../queues/index.js';
import { compose, renderTemplate } from './nudgeEngine.js';

export async function deliverNudge(job: DeliverJob): Promise<Nudge | null> {
  if (job.dedupKey) {
    const fresh = await redis.set(`dedup:${job.dedupKey}`, '1', 'EX', job.dedupTtlSeconds ?? 6 * 3600, 'NX');
    if (fresh !== 'OK') {
      logger.debug({ key: job.dedupKey }, 'nudge deduplicated');
      return null;
    }
  }
  const buddy = await prisma.buddy.findUnique({ where: { id: job.buddyId } });
  if (!buddy || !buddy.active) return null;

  const composed = await compose({
    trigger: job.trigger,
    templateKey: job.templateKey,
    language: buddy.languagePref,
    literacy: buddy.literacyLevel,
    channel: 'whatsapp',
    facts: job.facts,
  });
  if (composed.rejected) logger.warn({ reason: composed.rejected }, 'LLM nudge rejected by validator; used template');

  const nudge = await prisma.nudge.create({
    data: {
      buddyId: buddy.id,
      unitId: job.unitId ?? null,
      trigger: job.trigger,
      content: composed.text,
      language: buddy.languagePref,
      channel: 'whatsapp',
      generatedBy: composed.generatedBy,
    },
  });

  const phone = decrypt(buddy.phoneEnc);
  const res = job.buttons?.length
    ? await sendWhatsAppButtons(phone, composed.text, job.buttons)
    : await sendWhatsAppText(phone, composed.text);

  if (!res.ok) {
    await prisma.nudge.update({ where: { id: nudge.id }, data: { state: 'failed', error: res.error } });
    return sendSmsFallback(nudge.id, job);
  }
  const updated = await prisma.nudge.update({
    where: { id: nudge.id },
    data: { state: 'sent', sentAt: new Date(), providerMsgId: res.providerMsgId },
  });
  await enqueueSmsFallback(nudge.id, env.SMS_FALLBACK_DELAY_MS);
  return updated;
}

/**
 * Sends the SMS version of a nudge if the WhatsApp one was never delivered.
 * Creates a new Nudge row (channel sms) and marks the original fell_back.
 */
export async function sendSmsFallback(nudgeId: string, original?: DeliverJob): Promise<Nudge | null> {
  const nudge = await prisma.nudge.findUnique({ where: { id: nudgeId }, include: { buddy: true } });
  if (!nudge) return null;
  if (nudge.deliveredAt || nudge.readAt || nudge.state === 'fell_back') return null;

  const facts = original?.facts ?? {};
  const text = original
    ? renderTemplate(original.templateKey, nudge.language, 'sms', facts)
    : // No job context (delayed fallback): shorten the WhatsApp text to one SMS
      shortenForSms(nudge.content);

  const sms = await prisma.nudge.create({
    data: {
      buddyId: nudge.buddyId,
      unitId: nudge.unitId,
      trigger: nudge.trigger,
      content: text,
      language: nudge.language,
      channel: 'sms',
      generatedBy: 'template',
    },
  });
  const res = await sendSms(decrypt(nudge.buddy.phoneEnc), text);
  await prisma.nudge.update({ where: { id: nudge.id }, data: { state: 'fell_back' } });
  return prisma.nudge.update({
    where: { id: sms.id },
    data: res.ok
      ? { state: 'sent', sentAt: new Date(), providerMsgId: res.providerMsgId }
      : { state: 'failed', error: res.error },
  });
}

function shortenForSms(text: string): string {
  const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
  const msg = `Waka Go: ${first}`;
  return msg.length <= 160 ? msg : `${msg.slice(0, 159)}…`;
}

/** Apply a provider delivery receipt. */
export async function applyReceipt(providerMsgId: string, status: 'sent' | 'delivered' | 'read' | 'failed', error?: string) {
  const n = await prisma.nudge.findUnique({ where: { providerMsgId } });
  if (!n) return;
  const now = new Date();
  const data: Record<string, unknown> = {};
  if (status === 'delivered') Object.assign(data, { deliveredAt: n.deliveredAt ?? now, state: n.state === 'read' ? 'read' : 'delivered' });
  if (status === 'read') Object.assign(data, { readAt: now, deliveredAt: n.deliveredAt ?? now, state: 'read' });
  if (status === 'failed') Object.assign(data, { state: 'failed', error: error ?? 'provider failure' });
  if (Object.keys(data).length) await prisma.nudge.update({ where: { id: n.id }, data });
  if (status === 'failed' && n.channel === 'whatsapp' && n.state !== 'fell_back') await sendSmsFallback(n.id);
}
