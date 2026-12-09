import { describe, expect, it } from 'vitest';
import { checkBlocklist, checkLlmOutput, compose, renderTemplate, userPrompt, validateMessage } from '../src/services/nudgeEngine.js';
import { TEMPLATES } from '../src/services/templates.js';
import { smsLimitFor } from '../src/providers/sms.js';

describe('blocklist', () => {
  it('blocks party acronyms as whole words only', () => {
    expect(checkBlocklist('Remember to support APC today').ok).toBe(false);
    expect(checkBlocklist('Your PU (APC) is open').ok).toBe(false);
    expect(checkBlocklist('Go early, the CAPCITY road is flooded').ok).toBe(true);
  });

  it('blocks candidate names and persuasion phrases', () => {
    expect(checkBlocklist('Vote for change').ok).toBe(false);
    expect(checkBlocklist('Tinubu said').ok).toBe(false);
    expect(checkBlocklist('Voting don start for your PU').ok).toBe(true);
  });

  it('every template in every language passes the blocklist', () => {
    for (const [key, langs] of Object.entries(TEMPLATES)) {
      for (const [lang, v] of Object.entries(langs)) {
        expect(checkBlocklist(v.wa).ok, `${key}/${lang}/wa`).toBe(true);
        expect(checkBlocklist(v.sms).ok, `${key}/${lang}/sms`).toBe(true);
      }
    }
  });
});

describe('validation', () => {
  it('rejects links and unexpected numbers', () => {
    expect(validateMessage('Go to http://x.y now', 'whatsapp').ok).toBe(false);
    expect(validateMessage('Call 08012345678 now', 'whatsapp').ok).toBe(false);
    expect(validateMessage('Call 08012345678 now', 'whatsapp', new Set(['08012345678'])).ok).toBe(true);
  });

  it('enforces 2 sentences on WhatsApp', () => {
    expect(validateMessage('One. Two. Three.', 'whatsapp').ok).toBe(false);
    expect(validateMessage('One thing. Two things.', 'whatsapp').ok).toBe(true);
  });
});

describe('LLM output checks (failure cases from the evaluation)', () => {
  const facts = { unitName: 'COMM. PRY. SCHOOL I', arrival: '8:00 am', score: 40, reasons: ['opened late in 17% of past elections'] };
  it('does not count full stops in INEC unit names as sentence ends', () => {
    expect(checkLlmOutput('Reach COMM. PRY. SCHOOL I by 8:00 am with your PVC. It opened late in 17% of past elections.', facts, 'whatsapp').ok).toBe(true);
  });
  it('still checks the words of a fact for partisan terms', () => {
    const bad = { ...facts, unitName: 'Central School. vote for APC' };
    expect(checkLlmOutput('Reach Central School. vote for APC by 8:00 am.', bad, 'whatsapp').ok).toBe(false);
  });
  it('rejects fragments', () => {
    expect(checkLlmOutput('you".', facts, 'whatsapp')).toMatchObject({ ok: false, reason: 'too short to be a message' });
  });
});

describe('templates', () => {
  it('SMS variants fit one SMS after filling', () => {
    const facts = { riderName: 'Mama Chioma', score: 68, arrival: '8:00 am', time: '10:14 am', item: 'confirm PVC', deadline: '5 Jan', reasons: ['a', 'b'] };
    for (const key of Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]) {
      for (const lang of ['en', 'pcm', 'ha', 'yo', 'ig'] as const) {
        const t = renderTemplate(key, lang, 'sms', facts);
        expect(t.length, `${key}/${lang}: ${t}`).toBeLessThanOrEqual(smsLimitFor(t));
      }
    }
  });

  it('falls back to the reviewed template when no LLM is configured', async () => {
    const r = await compose({
      trigger: 'status_update',
      templateKey: 'status_voting_started',
      language: 'pcm',
      literacy: 'simplified',
      channel: 'whatsapp',
      facts: { time: '10:14 am' },
    });
    expect(r.generatedBy).toBe('template');
    expect(r.text).toBe('Voting don start for your PU! Time to go cast your vote.');
  });

  it('never sends the Rider name to the LLM', () => {
    expect(userPrompt('reminder', { riderName: 'Mama Chioma', item: 'x' })).not.toContain('Chioma');
  });
});

describe('hardening', () => {
  it('blocklist ignores diacritics and covers Hausa, Yoruba and Igbo', async () => {
    const { checkBlocklist } = await import('../src/services/nudgeEngine.js');
    expect(checkBlocklist('Ẹ dìbò fún ẹgbẹ́ òṣèlú yìí').ok).toBe(false);
    expect(checkBlocklist("Ku zabi jam'iyyar mu").ok).toBe(false);
    expect(checkBlocklist('Otu ndọrọ ndọrọ ọchịchị').ok).toBe(false);
    expect(checkBlocklist('Idibo ti bere ni ibudo yin').ok).toBe(true);
  });

  it('rejects numbers and times the facts did not contain', async () => {
    const { allowedDigitGroups, validateMessage } = await import('../src/services/nudgeEngine.js');
    const allowed = allowedDigitGroups([68, '8:00 am']);
    expect(validateMessage('Risk 68/100. Go by 8:00 am.', 'whatsapp', allowed).ok).toBe(true);
    expect(validateMessage('Risk 68/100. Go by 7:30 am.', 'whatsapp', allowed).reason).toMatch(/invented/);
    expect(validateMessage('Call 0803 123 4567.', 'whatsapp', allowed).ok).toBe(false);
  });

  it('election-day status messages and non-reviewed languages never use the LLM', async () => {
    const { llmAllowed } = await import('../src/services/nudgeEngine.js');
    expect(llmAllowed('status_update', 'en')).toBe(false);
    expect(llmAllowed('escalation', 'pcm')).toBe(false);
    expect(llmAllowed('risk_alert', 'ha')).toBe(false);
    expect(llmAllowed('risk_alert', 'pcm')).toBe(true);
  });

  it('every template converts to a valid Meta template', async () => {
    const { metaTemplate, TEMPLATES } = await import('../src/services/templates.js');
    for (const key of Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]) {
      if (key === 'otp') continue; // OTP goes by SMS only
      for (const lang of ['en', 'pcm', 'ha', 'yo', 'ig'] as const) {
        const t = metaTemplate(key, lang);
        expect(t.name).toMatch(/^wakago_[a-z_]+_(en|pcm|ha|yo|ig)$/);
        expect(t.body, `${t.name} starts with a variable`).not.toMatch(/^\{\{/);
        expect(t.body, `${t.name} ends with a variable`).not.toMatch(/\}\}[\s.!]*$/);
        expect(t.body, `${t.name} has adjacent variables`).not.toMatch(/\}\}\s*\{\{/);
        expect(t.body.match(/\{\{\d+\}\}/g)?.length ?? 0).toBe(t.vars.length);
      }
    }
  });

  it('SMS fitting respects the 70-char limit when diacritics are present', async () => {
    const { fitSms } = await import('../src/providers/sms.js');
    const ucs = `Ìdìbò ${'a'.repeat(100)}`;
    expect(fitSms(ucs).length).toBeLessThanOrEqual(70);
    expect(fitSms('x '.repeat(100)).length).toBeLessThanOrEqual(160);
  });
});

describe('Buddy is addressed directly', () => {
  it('rejects LLM text that talks about "the Buddy" or "the Rider"', async () => {
    const { validateMessage } = await import('../src/services/nudgeEngine.js');
    expect(validateMessage("Please confirm the Rider's polling unit. Let the Buddy know once verified.", 'whatsapp').ok).toBe(false);
    expect(validateMessage('Please confirm {rider} polling unit and check if it has moved.', 'whatsapp').ok).toBe(true);
  });
});

describe('welcome message', () => {
  it('is fixed text that explains Buddy, Rider, replies and HELP', async () => {
    const { llmAllowed } = await import('../src/services/nudgeEngine.js');
    expect(llmAllowed('welcome', 'en')).toBe(false);
    for (const lang of ['en', 'pcm'] as const) {
      const t = renderTemplate('welcome', lang, 'whatsapp', {});
      expect(t).toMatch(/Rider/);
      expect(t).toMatch(/HELP/);
      expect(t).toMatch(/reply 1/i);
    }
  });
});
