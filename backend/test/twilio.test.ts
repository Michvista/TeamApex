import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { redis } from '../src/lib/redis.js';
import { numberedOptions, resolveNumberedReply, verifyTwilioSignature } from '../src/providers/twilioWhatsapp.js';
import { sendWhatsAppButtons, sendWhatsAppTemplate, whatsappConfigured } from '../src/providers/whatsapp.js';
import { fromTwilio } from '../src/routes/webhooks.js';

const saved = { ...env };
afterEach(() => {
  Object.assign(env, saved);
  vi.unstubAllGlobals();
});

function useTwilio() {
  Object.assign(env, { WHATSAPP_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC_test', TWILIO_AUTH_TOKEN: 'tok', TWILIO_WHATSAPP_FROM: '+14155238886', TWILIO_CONTENT_SIDS: '{}' });
}

function captureTwilio() {
  const calls: URLSearchParams[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    calls.push(new URLSearchParams(String(init.body)));
    return new Response(JSON.stringify({ sid: `SM${calls.length}` }), { status: 201, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

describe('Twilio WhatsApp', () => {
  it("verifies X-Twilio-Signature with Twilio's documented example", () => {
    env.TWILIO_AUTH_TOKEN = '12345';
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
    const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
    expect(verifyTwilioSignature(url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(true);
    expect(verifyTwilioSignature(url, { ...params, Digits: '9999' }, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
    expect(verifyTwilioSignature(url, params, undefined)).toBe(false);
  });

  it('converts inbound form fields to the internal message shape', () => {
    expect(fromTwilio({ From: 'whatsapp:+2348031234567', MessageSid: 'SM1', Body: 'STATUS 04-15-13-001', NumMedia: '0' })).toMatchObject({
      from: '2348031234567', id: 'SM1', type: 'text', text: { body: 'STATUS 04-15-13-001' },
    });
    expect(fromTwilio({ From: 'whatsapp:+2348031234567', MessageSid: 'SM2', NumMedia: '1', MediaContentType0: 'audio/ogg', MediaUrl0: 'https://api.twilio.com/x' })).toMatchObject({
      type: 'audio', audio: { id: 'https://api.twilio.com/x' },
    });
    expect(fromTwilio({ From: 'whatsapp:+2348031234567', MessageSid: 'SM3', Body: 'Done', ButtonPayload: '1' })).toMatchObject({ type: 'button', button: { payload: '1' } });
    expect(fromTwilio({ From: 'not-a-number', MessageSid: 'SM4' })).toBeNull();
  });

  it('sends buttons as numbered options and maps a numbered reply back to the button id', async () => {
    useTwilio();
    expect(whatsappConfigured()).toBe(true);
    const calls = captureTwilio();
    const r = await sendWhatsAppButtons('+2348031234567', 'Have you collected your PVC?', [{ id: 'CHK:abc:done', title: 'Done' }, { id: 'CHK:abc:escalate', title: 'Need help' }]);
    expect(r).toMatchObject({ ok: true, providerMsgId: 'SM1' });
    expect(calls[0]!.get('To')).toBe('whatsapp:+2348031234567');
    expect(calls[0]!.get('From')).toBe('whatsapp:+14155238886');
    expect(calls[0]!.get('Body')).toBe(numberedOptions('Have you collected your PVC?', [{ id: '', title: 'Done' }, { id: '', title: 'Need help' }]));
    expect(await resolveNumberedReply('+2348031234567', '2')).toBe('CHK:abc:escalate');
    expect(await resolveNumberedReply('+2348031234567', '2')).toBeNull(); // used once
  });

  it('uses an approved Content template when configured, plain text otherwise', async () => {
    useTwilio();
    env.TWILIO_CONTENT_SIDS = JSON.stringify({ wakago_reminder_en: 'HX123' });
    const calls = captureTwilio();
    await sendWhatsAppTemplate('+2348031234567', 'wakago_reminder_en', 'en', ['Mama Chioma', 'collect PVC'], [], 'Reminder for Mama Chioma: collect PVC');
    expect(calls[0]!.get('ContentSid')).toBe('HX123');
    expect(JSON.parse(calls[0]!.get('ContentVariables')!)).toEqual({ 1: 'Mama Chioma', 2: 'collect PVC' });
    await sendWhatsAppTemplate('+2348031234567', 'wakago_other_en', 'en', ['x'], [], 'Plain text version');
    expect(calls[1]!.get('ContentSid')).toBeNull();
    expect(calls[1]!.get('Body')).toBe('Plain text version');
  });

  it('flags the closed 24h window so the SMS fallback takes over', async () => {
    useTwilio();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 63016, message: 'outside window' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    const r = await sendWhatsAppTemplate('+2348031234567', 'wakago_x_en', 'en', [], [], 'hi');
    expect(r).toMatchObject({ ok: false, windowClosed: true });
  });

  it('mocks instead of sending when Twilio is selected but not configured', async () => {
    Object.assign(env, { WHATSAPP_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: undefined });
    expect(whatsappConfigured()).toBe(false);
    const r = await sendWhatsAppButtons('+2348031234567', 'x', [{ id: 'a', title: 'A' }]);
    expect(r.mocked).toBe(true);
    await redis.del('unused'); // keep the shared connection warm for other suites
  });
});
