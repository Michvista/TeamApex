/**
 * Groq: text translation drafts (offline, reviewed by people before use) and
 * speech-to-text for WhatsApp voice notes (Whisper).
 */
import { env } from "../config/env.js";
import { fetchWithTimeout } from "../lib/http.js";
import type { Language } from "@prisma/client";

export const groqConfigured = () => Boolean(env.GROQ_API_KEY);

/**
 * gpt-oss models reason before answering and those tokens count against max_tokens.
 * Keep reasoning short, leave it out of the reply, and give it room on top of the answer budget.
 */
export function groqModelParams(model: string, maxTokens: number) {
  if (!model.startsWith("openai/gpt-oss"))
    return { model, max_tokens: maxTokens };
  return {
    model,
    max_tokens: maxTokens + 1024,
    reasoning_effort: "low",
    include_reasoning: false,
  };
}

export async function groqChat(
  system: string,
  user: string,
  opts: {
    model?: string;
    maxTokens?: number;
    temperature?: number;
    json?: boolean;
  } = {},
) {
  if (!env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not set");
  // free-tier token-per-minute limits: wait as long as Groq asks (capped), up to 4 retries
  for (let attempt = 0; ; attempt++) {
    const res = await fetchWithTimeout(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          ...groqModelParams(
            opts.model ?? env.GROQ_TRANSLATE_MODEL,
            opts.maxTokens ?? 800,
          ),
          temperature: opts.temperature ?? 0.2,
          ...(opts.json ? { response_format: { type: "json_object" } } : {}),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      },
      60_000,
    );
    if (res.status === 429 && attempt < 4) {
      const body = await res.text();
      const hinted =
        Number(res.headers.get("retry-after")) ||
        Number(/try again in ([\d.]+)s/.exec(body)?.[1]);
      await new Promise((r) =>
        setTimeout(r, Math.min(60, (hinted || 10) + 1) * 1000),
      );
      continue;
    }
    if (!res.ok)
      throw new Error(
        `Groq HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
      );
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = json.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("Groq returned no text");
    return text;
  }
}

/**
 * Whisper language hints. Whisper covers Yoruba and Hausa; it has no Igbo, so
 * Igbo voice notes are auto-detected and are the least reliable. Pidgin is
 * transcribed as English.
 */
const WHISPER_LANG: Partial<Record<Language, string>> = {
  en: "en",
  pcm: "en",
  yo: "yo",
  ha: "ha",
};

export async function transcribe(
  audio: Buffer,
  mimeType: string,
  language?: Language,
): Promise<string> {
  if (!env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not set");
  const form = new FormData();
  const ext = mimeType.includes("ogg")
    ? "ogg"
    : mimeType.includes("mpeg")
      ? "mp3"
      : mimeType.includes("mp4") || mimeType.includes("aac")
        ? "m4a"
        : "wav";
  form.append(
    "file",
    new Blob([new Uint8Array(audio)], { type: mimeType }),
    `voice.${ext}`,
  );
  form.append("model", env.GROQ_STT_MODEL);
  form.append("response_format", "json");
  form.append("temperature", "0");
  const hint = language ? WHISPER_LANG[language] : undefined;
  if (hint) form.append("language", hint);
  const res = await fetchWithTimeout(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: form,
    },
    30_000,
  );
  if (!res.ok) throw new Error(`Groq STT HTTP ${res.status}`);
  return (((await res.json()) as { text?: string }).text ?? "").trim();
}
