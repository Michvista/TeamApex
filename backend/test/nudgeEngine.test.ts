import { describe, expect, it } from 'vitest';
import { checkBlocklist, compose, renderTemplate, userPrompt, validateMessage } from '../src/services/nudgeEngine.js';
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
    expect(validateMessage('Call 08012345678 now', 'whatsapp', ['08012345678']).ok).toBe(true);
  });

  it('enforces 2 sentences on WhatsApp', () => {
    expect(validateMessage('One. Two. Three.', 'whatsapp').ok).toBe(false);
    expect(validateMessage('One thing. Two things.', 'whatsapp').ok).toBe(true);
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
