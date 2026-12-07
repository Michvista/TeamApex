/**
 * Reviewed translations for Hausa, Yoruba and Igbo, kept in data/i18n/<lang>.json.
 *
 * `npm run i18n:translate` writes machine DRAFTS there (Groq). A draft is never
 * used until a native speaker sets "reviewedBy" on it. Only then does it
 * replace the built-in text, and only if it keeps exactly the same
 * {placeholders} as the English original.
 */
import { env } from '../config/env.js';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Language } from '@prisma/client';

export const I18N_DIR = fileURLToPath(new URL('../../data/i18n/', import.meta.url));
export const TRANSLATED_LANGS = ['ha', 'yo', 'ig'] as const;
export type TranslatedLang = (typeof TRANSLATED_LANGS)[number];

export interface Entry {
  text: string;
  /** machine source, e.g. "groq:openai/gpt-oss-120b" */
  draftBy?: string;
  /** name of the native-speaker reviewer; null/absent = draft, not used */
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}
export interface LangFile {
  language: TranslatedLang;
  templates: Record<string, { wa?: Entry; sms?: Entry }>;
  statusLabels: Record<string, Entry>;
  audioGuides: Record<string, Entry>;
}

export const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

export function loadLangFile(lang: TranslatedLang): LangFile | null {
  const p = `${I18N_DIR}${lang}.json`;
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8')) as LangFile;
}

/** Reviewed by a native speaker, or (staging demos only, I18N_USE_DRAFTS) any machine draft. */
const isReviewed = (e: Entry | undefined): e is Entry => Boolean(e?.text && (e.reviewedBy || env.I18N_USE_DRAFTS));

/** Reviewed text for one entry, or undefined. `english` guards the placeholders. */
export function reviewedText(e: Entry | undefined, english: string): string | undefined {
  if (!isReviewed(e)) return undefined;
  return placeholders(e.text) === placeholders(english) ? e.text : undefined;
}

export function reviewedFiles(): Partial<Record<Language, LangFile>> {
  const out: Partial<Record<Language, LangFile>> = {};
  for (const l of TRANSLATED_LANGS) {
    const f = loadLangFile(l);
    if (f) out[l] = f;
  }
  return out;
}
