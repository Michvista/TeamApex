import { env } from '../config/env.js';
import { groqModelParams } from './groq.js';
import { recordLlm } from '../lib/llmHealth.js';
import { logger } from '../lib/logger.js';

export interface LlmResult {
  text: string;
  provider: 'gemini' | 'groq';
}

const TIMEOUT_MS = 8000;

async function withTimeout<T>(p: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await p(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

async function gemini(system: string, user: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`;
  return withTimeout(async (signal) => {
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 160 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const json = (await res.json()) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[] };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!text) throw new Error('Gemini returned no text');
    // a message cut off by the token limit can read fine but drop the end (e.g. the time); never use it
    if (json.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error('Gemini output was truncated');
    return text;
  });
}

async function groq(system: string, user: string): Promise<string> {
  return withTimeout(async (signal) => {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({
        ...groqModelParams(env.GROQ_MODEL, 160),
        temperature: 0.4,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Groq HTTP ${res.status}`);
    const json = (await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string } }[] };
    const text = json.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Groq returned no text');
    if (json.choices?.[0]?.finish_reason === 'length') throw new Error('Groq output was truncated');
    return text;
  });
}

/** Gemini first, Groq as fallback. Returns null when neither is configured or both fail. */
export async function generate(system: string, user: string): Promise<LlmResult | null> {
  if (env.GEMINI_API_KEY) {
    try {
      const text = await gemini(system, user);
      await recordLlm('gemini_ok');
      return { text, provider: 'gemini' };
    } catch (e) {
      await recordLlm('gemini_fail');
      logger.warn({ err: (e as Error).message, model: env.GEMINI_MODEL }, 'Gemini failed, trying Groq');
    }
  }
  if (env.GROQ_API_KEY) {
    try {
      const text = await groq(system, user);
      await recordLlm('groq_ok');
      return { text, provider: 'groq' };
    } catch (e) {
      await recordLlm('groq_fail');
      logger.warn({ err: (e as Error).message }, 'Groq failed, using template');
    }
  }
  return null;
}
