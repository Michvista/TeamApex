/**
 * Delivery to Buddies.
 *
 *  - Inside WhatsApp's 24h customer-service window (Buddy messaged us in the
 *    last 24h): free-form text / buttons, possibly LLM-written.
 *  - Outside it: the pre-approved Meta template for that trigger + language,
 *    with facts as parameters (Meta rejects free-form messages there).
 *  - Not delivered after SMS_FALLBACK_DELAY_MS, or failed: one SMS, claimed
 *    atomically so the delayed job and a failure receipt never both send.
 */
import type { Buddy, Nudge } from '@prisma/client';
import { env } from '../config/env.js';
import { decrypt } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { fitSms, sendSms } from '../providers/sms.js';
import { sendWhatsAppButtons, sendWhatsAppTemplate, sendWhatsAppText, type WaSendResult } from '../providers/whatsapp.js';
import { enqueueSmsFallback, type DeliverJob } from '../queues/index.js';
import { compose, personalise, renderTemplate, templateParams } from './nudgeEngine.js';
import { metaTemplate } from './templates.js';

/** Small safety margin so we never send free-form right at the window edge. */
const WINDOW_MS = 24 * 3600 * 1000 - 10 * 60 * 1000;

export const inServiceWindow = (b: Pick<Buddy, 'lastInboundAt'>, now = new Date()) =>
  !!b.lastInboundAt && now.getTime() - b.lastInboundAt.getTime() < WINDOW_MS;

/**
 * Dedup: the key is claimed as "pending" before sending and only made durable
 * after a successful send. If the send throws, the claim is released so the
 * BullMQ retry actually retries.
 */
async function claimDedup(key: string): Promise<boolean> {
  return (await redis.set(`dedup:${key}`, 'pending', 'EX', 300, 'NX')) === 'OK';
}

export async function deliverNudge(job: DeliverJob, now = new Date()): Promise<Nudge | null> {
  if (job.dedupKey && !(await claimDedup(job.dedupKey))) {
    logger.debug({ key: job.dedupKey }, 'nudge deduplicated');
    return null;
  }
  try {
    const result = await deliver(job, now);
    if (job.dedupKey) await redis.set(`dedup:${job.dedupKey}`, 'sent', 'EX', job.dedupTtlSeconds ?? 6 * 3600);
    return result;
  } catch (e) {
    if (job.dedupKey) await redis.del(`dedup:${job.dedupKey}`);
    // The Buddy deleted their data while this message was being prepared: nothing to record, don't retry.
    if ((e as { code?: string }).code === 'P2003' && !(await prisma.buddy.findUnique({ where: { id: job.buddyId }, select: { id: true } }))) {
      logger.info({ buddyId: job.buddyId }, 'nudge dropped: buddy erased');
      return null;
    }
    throw e;
  }
}

async function deliver(job: DeliverJob, now: Date): Promise<Nudge | null> {
  const buddy = await prisma.buddy.findUnique({ where: { id: job.buddyId } });
  if (!buddy || !buddy.active) return null;
  const phone = decrypt(buddy.phoneEnc);

  let res: WaSendResult | null = null;
  let content = '';
  let generatedBy = 'template';
  let templateName: string | null = null;

  if (inServiceWindow(buddy, now)) {
    const c = await compose({
      trigger: job.trigger,
      templateKey: job.templateKey,
      language: buddy.languagePref,
      literacy: buddy.literacyLevel,
      channel: 'whatsapp',
      facts: job.facts,
    });
    if (c.rejected) logger.warn({ reason: c.rejected }, 'LLM nudge rejected by validator; used template');
    content = personalise(c.text, job.facts.riderName, buddy.languagePref);
    generatedBy = c.generatedBy;
    res = job.buttons?.length ? await sendWhatsAppButtons(phone, content, job.buttons) : await sendWhatsAppText(phone, content);
    if (!res.ok && res.windowClosed) res = null; // our lastInboundAt was stale: use the template
  }

  if (!res) {
    const t = metaTemplate(job.templateKey, buddy.languagePref);
    templateName = t.name;
    generatedBy = 'template';
    content = renderTemplate(job.templateKey, buddy.languagePref, 'whatsapp', job.facts);
    res = await sendWhatsAppTemplate(phone, t.name, t.languageCode, templateParams(t.vars, job.facts), t.buttons.length ? (job.buttons ?? []).map((b) => b.id) : [], content);
  }

  const nudge = await prisma.nudge.create({
    data: {
      buddyId: buddy.id,
      unitId: job.unitId ?? null,
      trigger: job.trigger,
      content,
      language: buddy.languagePref,
      channel: 'whatsapp',
      generatedBy,
      templateName,
      smsText: renderTemplate(job.templateKey, buddy.languagePref, 'sms', job.facts),
      ...(res.ok ? { state: 'sent', sentAt: now, providerMsgId: res.providerMsgId } : { state: 'failed', error: res.error }),
    },
  });

  if (!res.ok) return sendSmsFallback(nudge.id, job);
  await enqueueSmsFallback(nudge.id, env.SMS_FALLBACK_DELAY_MS);
  return nudge;
}

/**
 * Send the SMS version of a WhatsApp nudge that was never delivered. The
 * original row is atomically moved to fell_back first; whoever wins that
 * update sends, everyone else returns null.
 */
export async function sendSmsFallback(nudgeId: string, original?: DeliverJob): Promise<Nudge | null> {
  const claimed = await prisma.nudge.updateMany({
    where: { id: nudgeId, channel: 'whatsapp', deliveredAt: null, readAt: null, state: { in: ['queued', 'sent', 'failed'] } },
    data: { state: 'fell_back' },
  });
  if (claimed.count === 0) return null;
  const nudge = await prisma.nudge.findUniqueOrThrow({ where: { id: nudgeId }, include: { buddy: true } });

  // the SMS version saved at send time; older rows without one fall back to the first sentence
  const text = original
    ? renderTemplate(original.templateKey, nudge.language, 'sms', original.facts)
    : (nudge.smsText ?? fitSms(`Waka Go: ${nudge.content.split(/(?<=[.!?])\s/)[0] ?? nudge.content}`));

  const res = await sendSms(decrypt(nudge.buddy.phoneEnc), text);
  return prisma.nudge.create({
    data: {
      buddyId: nudge.buddyId,
      unitId: nudge.unitId,
      trigger: nudge.trigger,
      content: text,
      language: nudge.language,
      channel: 'sms',
      generatedBy: 'template',
      ...(res.ok ? { state: 'sent', sentAt: new Date(), providerMsgId: res.providerMsgId } : { state: 'failed', error: res.error }),
    },
  });
}

/** Apply a provider delivery receipt. */
export async function applyReceipt(providerMsgId: string, status: 'sent' | 'delivered' | 'read' | 'failed', error?: string) {
  const n = await prisma.nudge.findUnique({ where: { providerMsgId } });
  if (!n) return;
  const now = new Date();
  if (status === 'delivered' || status === 'read') {
    // a fell_back WhatsApp that arrives late still records delivery; state stays fell_back
    const keepState = n.state === 'fell_back' || (n.state === 'read' && status === 'delivered');
    await prisma.nudge.update({
      where: { id: n.id },
      data: {
        deliveredAt: n.deliveredAt ?? now,
        ...(status === 'read' ? { readAt: n.readAt ?? now } : {}),
        ...(keepState ? {} : { state: status }),
      },
    });
  } else if (status === 'failed') {
    if (n.channel === 'whatsapp') {
      await prisma.nudge.updateMany({ where: { id: n.id, state: { in: ['queued', 'sent'] } }, data: { state: 'failed', error: error ?? 'provider failure' } });
      await sendSmsFallback(n.id);
    } else {
      await prisma.nudge.update({ where: { id: n.id }, data: { state: 'failed', error: error ?? 'provider failure' } });
    }
  }
}

/** Record an inbound WhatsApp message from a Buddy: opens the 24h free-form window. */
export async function touchInbound(phoneHash: string, at = new Date()) {
  await prisma.buddy.updateMany({ where: { phoneHash }, data: { lastInboundAt: at } });
}
