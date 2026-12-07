/**
 * Generate the audio guides with the hosted YarnGPT API and save them under public/audio,
 * which the API serves at /audio/<topic>.<lang>.mp3.
 *
 *   YARNGPT_API_KEY=... npm run audio:yarngpt                 # every language that has reviewed text
 *   YARNGPT_API_KEY=... npm run audio:yarngpt -- --lang en --lang pcm --voice idera
 *
 * English and Pidgin come from data/audio-guides/en.json (written in-house). Hausa, Yoruba and Igbo come
 * from data/i18n/<lang>.json and are only voiced once a native speaker has set "reviewedBy".
 * Writes public/audio/manifest.json, which the demo seed and `npm run media:register` read.
 * Files whose script and voice are unchanged are skipped (the free tier allows ~120 requests a day).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadLangFile, TRANSLATED_LANGS, type TranslatedLang } from '../services/i18n.js';

const API = 'https://api.yarngpt.ai/api/v1';
const OUT = fileURLToPath(new URL('../../public/audio/', import.meta.url));
const TOPICS = ['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights'] as const;
const ALL_LANGS = ['en', 'pcm', ...TRANSLATED_LANGS] as const;

const { values } = parseArgs({ options: { lang: { type: 'string', multiple: true }, voice: { type: 'string' }, force: { type: 'boolean', default: false } } });
const key = process.env.YARNGPT_API_KEY;
const voice = values.voice ?? process.env.YARNGPT_VOICE ?? 'idera';

export interface ManifestItem { file: string; language: string; topic: string; voice: string; scriptHash: string; reviewedBy?: string }

function scripts(lang: string): Partial<Record<(typeof TOPICS)[number], { text: string; reviewedBy?: string }>> {
  if (lang === 'en' || lang === 'pcm') {
    const guides = JSON.parse(readFileSync(fileURLToPath(new URL('../../data/audio-guides/en.json', import.meta.url)), 'utf8')) as Record<string, Record<string, string>>;
    return Object.fromEntries(TOPICS.map((t) => [t, { text: guides[lang][t], reviewedBy: 'Waka Go team' }]));
  }
  const file = loadLangFile(lang as TranslatedLang);
  const out: ReturnType<typeof scripts> = {};
  for (const t of TOPICS) {
    const e = file?.audioGuides[t];
    if (e?.reviewedBy) out[t] = { text: e.text, reviewedBy: e.reviewedBy };
  }
  return out;
}

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...init.headers } });
  const body = await res.text();
  if (!res.ok) throw new Error(`YarnGPT ${path} HTTP ${res.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body) as Record<string, unknown>;
}

async function synthesize(text: string, idempotencyKey: string): Promise<Buffer> {
  const job = await api('/tts', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ text, voice, output_format: 'mp3' }) });
  const id = job.job_id as string;
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await api(`/status/${id}`);
    if (s.status === 'completed' && s.audio_url) {
      const audio = await fetch(s.audio_url as string);
      if (!audio.ok) throw new Error(`audio download HTTP ${audio.status}`);
      return Buffer.from(await audio.arrayBuffer());
    }
    if (s.status === 'failed' || s.status === 'cancelled') throw new Error(`job ${id} ${s.status}: ${String(s.user_message ?? '')}`);
  }
  throw new Error(`job ${id} timed out`);
}

async function main() {
  if (!key) throw new Error('YARNGPT_API_KEY is not set');
  mkdirSync(OUT, { recursive: true });
  const manifestPath = `${OUT}manifest.json`;
  const manifest: ManifestItem[] = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
  const langs = (values.lang ?? ALL_LANGS) as string[];

  for (const lang of langs) {
    const byTopic = scripts(lang);
    const ready = Object.keys(byTopic).length;
    console.log(`${lang}: ${ready} reviewed script(s)`);
    for (const [topic, s] of Object.entries(byTopic)) {
      const file = `${topic}.${lang}.mp3`;
      const scriptHash = createHash('sha256').update(`${voice}\n${s.text}`).digest('hex').slice(0, 16);
      const prev = manifest.find((m) => m.file === file);
      if (!values.force && prev?.scriptHash === scriptHash && existsSync(OUT + file)) {
        console.log(`  ${file}: unchanged, skipped`);
        continue;
      }
      const audio = await synthesize(s.text, `wakago-${file}-${scriptHash}`);
      writeFileSync(OUT + file, audio);
      const item: ManifestItem = { file, language: lang, topic, voice, scriptHash, reviewedBy: s.reviewedBy };
      if (prev) Object.assign(prev, item);
      else manifest.push(item);
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      console.log(`  ${file}: ${(audio.length / 1024).toFixed(0)} KB`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
