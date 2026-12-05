/**
 * Groq: text translation drafts (offline, reviewed by people before use) and
 * speech-to-text for WhatsApp voice notes (Whisper).
 */
import { env } from '../config/env.js';
import { fetchWithTimeout } from '../lib/http.js';
import type { Language } from '@prisma/client';

export const groqConfigured = () => Boolean(env.GROQ_API_KEY);

export async function groqChat(system: string, user: string, opts: { model?: string; maxTokens?: number; temperature?: number; json?: boolean } = {}) {
  if (!env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is not set');
  const res = await fetchWithTimeout(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({
        model: opts.model ?? env.GROQ_TRANSLATE_MODEL,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 800,
        ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    },
    60_000,
  );
  if (!res.ok) throw new Error(`Groq HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = json.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Groq returned no text');
  return text;
}

/**
 * Whisper language hints. Whisper covers Yoruba and Hausa; it has no Igbo, so
 * Igbo voice notes are auto-detected and are the least reliable. Pidgin is
 * transcribed as English.
 */
const WHISPER_LANG: Partial<Record<Language, string>> = { en: 'en', pcm: 'en', yo: 'yo', ha: 'ha' };

export async function transcribe(audio: Buffer, mimeType: string, language?: Language): Promise<string> {
  if (!env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is not set');
  const form = new FormData();
  const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mpeg') ? 'mp3' : mimeType.includes('mp4') || mimeType.includes('aac') ? 'm4a' : 'wav';
  form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `voice.${ext}`);
  form.append('model', env.GROQ_STT_MODEL);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const hint = language ? WHISPER_LANG[language] : undefined;
  if (hint) form.append('language', hint);
  const res = await fetchWithTimeout(
    'https://api.groq.com/openai/v1/audio/transcriptions',
    { method: 'POST', headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` }, body: form },
    30_000,
  );
  if (!res.ok) throw new Error(`Groq STT HTTP ${res.status}`);
  return (((await res.json()) as { text?: string }).text ?? '').trim();
}
