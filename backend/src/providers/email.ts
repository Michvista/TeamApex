import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import type { SendResult } from './sms.js';

let transport: Transporter | null = null;

/** SMTP via SMTP_URL. Logged instead of sent when unset. */
export async function sendEmail(to: string, subject: string, text: string): Promise<SendResult> {
  if (!env.SMTP_URL) {
    logger.info({ subject }, '[email:mock] would send email');
    return { ok: true, mocked: true, providerMsgId: `mock-email-${Date.now()}` };
  }
  try {
    transport ??= nodemailer.createTransport({ url: env.SMTP_URL, connectionTimeout: env.HTTP_TIMEOUT_MS, socketTimeout: env.HTTP_TIMEOUT_MS } as SMTPTransport.Options);
    const info = await transport.sendMail({ from: env.EMAIL_FROM, to, subject, text });
    return { ok: true, providerMsgId: info.messageId };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
