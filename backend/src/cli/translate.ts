/**
 * Draft Hausa, Yoruba and Igbo translations with Groq, for native-speaker review.
 *
 *   npm run i18n:translate                 # all three languages, only missing entries
 *   npm run i18n:translate -- --lang yo    # one language
 *   npm run i18n:translate -- --force      # re-draft unreviewed entries too
 *
 * Writes data/i18n/<lang>.json. Nothing there is used by the app until a
 * reviewer fixes the text and sets "reviewedBy" (see data/i18n/README.md).
 * Reviewed entries are never overwritten.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { env } from '../config/env.js';
import { groqChat } from '../providers/groq.js';
import { I18N_DIR, loadLangFile, placeholders, TRANSLATED_LANGS, type Entry, type LangFile, type TranslatedLang } from '../services/i18n.js';
import { checkBlocklist } from '../services/nudgeEngine.js';
import { TEMPLATES, type TemplateKey } from '../services/templates.js';
import { STATUS_LABELS } from '../services/tracker.js';

const { values } = parseArgs({ options: { lang: { type: 'string', multiple: true }, force: { type: 'boolean', default: false } } });

const NAMES: Record<TranslatedLang, string> = { ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo' };
const GUIDES = JSON.parse(readFileSync(fileURLToPath(new URL('../../data/audio-guides/en.json', import.meta.url)), 'utf8')) as { en: Record<string, string> };

const system = (lang: TranslatedLang) => `You translate short civic messages for Waka Go, a strictly NON-PARTISAN voter-support service in Nigeria, from English into ${NAMES[lang]}.
Rules:
- Write natural, everyday ${NAMES[lang]} as spoken in Nigeria, for readers with basic literacy. Short sentences.
- Keep every {placeholder} in curly braces EXACTLY as written, untranslated, and keep each one exactly once.
- Keep these words as they are: Waka Go, PVC, BVAS, INEC, USSD, WhatsApp, STATUS, Buddy.
- Never mention any party, candidate, or who to vote for. Never add facts, dates, numbers or advice not in the source.
- mode "wa": use correct ${NAMES[lang]} orthography including tone marks/diacritics where standard.
- mode "sms": NO diacritics or special letters at all (plain A-Z only, e.g. "o" not "ọ", "d" not "ɗ"), at most the source's length + 20%.
Answer with JSON only: {"items":[{"id":"...","text":"..."}]} in the same order as the input.`;

interface Job { id: string; english: string; mode: 'wa' | 'sms' | 'speech'; set: (e: Entry) => void; existing?: Entry }

function jobsFor(lang: TranslatedLang, file: LangFile): Job[] {
  const jobs: Job[] = [];
  for (const key of Object.keys(TEMPLATES) as TemplateKey[]) {
    for (const mode of ['wa', 'sms'] as const) {
      file.templates[key] ??= {};
      const slot = file.templates[key]!;
      jobs.push({ id: `tpl:${key}:${mode}`, english: TEMPLATES[key].en[mode], mode, existing: slot[mode], set: (e) => (slot[mode] = e) });
    }
  }
  for (const [status, labels] of Object.entries(STATUS_LABELS)) {
    jobs.push({ id: `status:${status}`, english: labels.en, mode: 'sms', existing: file.statusLabels[status], set: (e) => (file.statusLabels[status] = e) });
  }
  for (const [topic, text] of Object.entries(GUIDES.en)) {
    jobs.push({ id: `guide:${topic}`, english: text, mode: 'speech', existing: file.audioGuides[topic], set: (e) => (file.audioGuides[topic] = e) });
  }
  return jobs.filter((j) => !j.existing?.reviewedBy && (values.force || !j.existing?.text));
}

function check(j: Job, text: string): string | null {
  if (placeholders(text) !== placeholders(j.english)) return `placeholders changed (${placeholders(text)} vs ${placeholders(j.english)})`;
  if (!checkBlocklist(text).ok) return 'contains a blocked term';
  if (j.mode === 'sms' && /[^\x20-\x7E\n]/.test(text)) return 'SMS text has non-GSM characters';
  return null;
}

async function main() {
  const langs = (values.lang ?? TRANSLATED_LANGS) as TranslatedLang[];
  for (const lang of langs) {
    const file: LangFile = loadLangFile(lang) ?? { language: lang, templates: {}, statusLabels: {}, audioGuides: {} };
    const jobs = jobsFor(lang, file);
    console.log(`${NAMES[lang]}: ${jobs.length} entries to draft`);
    let failed = 0;
    for (let i = 0; i < jobs.length; i += 8) {
      const batch = jobs.slice(i, i + 8);
      const input = batch.map((j) => ({ id: j.id, mode: j.mode === 'speech' ? 'wa' : j.mode, text: j.english }));
      const raw = await groqChat(system(lang), JSON.stringify({ items: input }), { json: true, maxTokens: 4000 });
      const out = new Map(((JSON.parse(raw) as { items?: { id: string; text: string }[] }).items ?? []).map((x) => [x.id, x.text?.replace(/[\u00a0\u202f\u2009\u200b]/g, ' ').normalize('NFC').trim()]));
      for (const j of batch) {
        const text = out.get(j.id);
        const problem = text ? check(j, text) : 'missing from model output';
        if (problem || !text) {
          failed++;
          console.warn(`  skipped ${j.id}: ${problem}`);
          continue;
        }
        j.set({ text, draftBy: `groq:${env.GROQ_TRANSLATE_MODEL}`, reviewedBy: null, reviewedAt: null });
      }
    }
    writeFileSync(`${I18N_DIR}${lang}.json`, `${JSON.stringify(file, null, 2)}\n`);
    console.log(`  wrote data/i18n/${lang}.json (${jobs.length - failed} drafted, ${failed} skipped)`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => process.exit()); // tracker imports open Redis/queue connections
