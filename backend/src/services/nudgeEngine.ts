/**
 * Multilingual Nudge Engine (Build Doc §7.2).
 *
 * Gemini (primary) -> Groq (fallback) -> reviewed template. Every LLM output
 * is validated (non-partisan blocklist, length, no links, no numbers or times
 * we did not supply) before it can be dispatched.
 *
 * Rider names are NEVER sent to the LLM: composition happens with the literal
 * placeholder {rider}, which the caller substitutes per recipient. That also
 * lets one generated message be cached and reused for every Buddy of a unit.
 */
import crypto from 'node:crypto';
import type { Language, LiteracyLevel, NudgeTrigger } from '@prisma/client';
import { llmLanguages } from '../config/env.js';
import { recordLlm } from '../lib/llmHealth.js';
import { redis } from '../lib/redis.js';
import { generate } from '../providers/llm.js';
import { fitSms, smsLimitFor } from '../providers/sms.js';
import { fill, LANGUAGE_NAMES, TEMPLATES, type TemplateKey } from './templates.js';

// --- Non-partisan blocklist -------------------------------------------------
/** Matched case-sensitively as whole words (short acronyms collide with normal words otherwise). */
const BLOCK_ACRONYMS = ['APC', 'PDP', 'LP', 'NNPP', 'APGA', 'ADC', 'SDP', 'YPP', 'ADP', 'PRP', 'ZLP', 'AAC', 'APM', 'BP', 'NRM', 'APP', 'AA'];
/**
 * Matched case- and diacritic-insensitively (text is NFD-normalised and marks
 * stripped, so "ẹgbẹ́ òṣèlú" matches "egbe oselu").
 */
const BLOCK_TERMS = [
  // English
  'all progressives congress', 'peoples democratic party', "people's democratic party", 'labour party',
  'new nigeria peoples party', 'all progressives grand alliance', 'african democratic congress', 'social democratic party',
  'tinubu', 'atiku', 'kwankwaso', 'shettima', 'peter obi', 'obidient', 'jagaban',
  'vote for', 'vote against', 'do not vote', "don't vote", 'candidate', 'party', 'campaign', 'rigging', 'rigged', 'rig the',
  'winner', 'manifesto', 'aspirant', 'governor', 'senator', 'president', 'thumbprint for',
  // Pidgin
  'vote am', 'vote dem', 'no vote', 'una vote for',
  // Hausa
  "jam'iyya", 'jamiyya', 'jam iyya', "dan takara", "'yan takara", 'yan takara', 'zabi', 'ku zabi', 'kada ku zabi', 'gwamna', 'shugaban kasa', 'kamfe', 'magudi',
  // Yoruba
  'egbe oselu', 'oludije', 'dibo fun', 'e dibo fun', 'ma dibo', 'gomina', 'aare', 'ipolongo', 'magomago',
  // Igbo
  'otu ndoro ndoro', 'ndoro ndoro ochichi', 'onye na-azo', 'onye na azo', 'tuo vootu', 'votu maka', 'gomina', 'onye isi ala', 'mkpasa',
];

const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’‘`]/g, "'");
const FOLDED_TERMS = BLOCK_TERMS.map(fold);

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

export function checkBlocklist(text: string): ValidationResult {
  for (const a of BLOCK_ACRONYMS) {
    if (new RegExp(`(^|[^A-Za-z])${a}([^A-Za-z]|$)`).test(text)) return { ok: false, reason: `blocked term "${a}"` };
  }
  const folded = fold(text);
  for (const t of FOLDED_TERMS) {
    if (new RegExp(`(^|[^a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(folded)) return { ok: false, reason: `blocked term "${t}"` };
  }
  return { ok: true };
}

const sentenceCount = (t: string) => t.split(/[.!?]+(\s|$)/).filter((s) => s.trim().length > 1).length;

/** Digit groups present in the facts we supplied: anything else in the output is invented. */
export function allowedDigitGroups(values: (string | number | undefined | null)[]): Set<string> {
  const out = new Set<string>(['100']); // risk scores are written "NN/100"
  for (const v of values) {
    if (v == null) continue;
    for (const m of String(v).match(/\d+/g) ?? []) {
      out.add(m);
      out.add(String(Number(m))); // "08" also allows "8"
    }
  }
  return out;
}

export function validateMessage(text: string, channel: 'whatsapp' | 'sms', allowedDigits: Set<string> = new Set()): ValidationResult {
  const bl = checkBlocklist(text);
  if (!bl.ok) return bl;
  if (/https?:\/\/|www\./i.test(text)) return { ok: false, reason: 'contains a link' };
  if (text.replace(/\{rider\}|X/g, '').trim().length < 20) return { ok: false, reason: 'too short to be a message' };
  // the message is read by the Buddy, so talking about "the Buddy" / "the Rider" in the third person reads wrong
  if (/\bthe (buddy|rider)\b/i.test(text)) return { ok: false, reason: 'refers to the Buddy or Rider in the third person' };
  // a phone number is one digit group when spaces/dashes are removed
  const compact = text.replace(/(\d)[\s-]+(?=\d)/g, '$1');
  for (const d of compact.match(/\d+/g) ?? []) {
    if (!allowedDigits.has(d) && !allowedDigits.has(String(Number(d)))) return { ok: false, reason: `invented number or time "${d}"` };
  }
  if (channel === 'whatsapp') {
    if (text.length > 400) return { ok: false, reason: 'too long for WhatsApp' };
    if (sentenceCount(text) > 2) return { ok: false, reason: 'more than 2 sentences' };
  } else {
    if (text.length > smsLimitFor(text)) return { ok: false, reason: 'too long for one SMS' };
    if (sentenceCount(text) > 1 && text.length > 70) return { ok: false, reason: 'more than 1 sentence for SMS' };
  }
  return { ok: true };
}

// --- Composition --------------------------------------------------------------
export interface NudgeFacts {
  riderName?: string | null;
  unitName?: string;
  score?: number;
  reasons?: string[];
  arrival?: string;
  time?: string;
  item?: string;
  deadline?: string;
  office?: string;
  bring?: string;
  status?: string;
  stalled?: boolean;
}

export interface ComposeInput {
  trigger: NudgeTrigger;
  templateKey: TemplateKey;
  language: Language;
  literacy: LiteracyLevel;
  channel: 'whatsapp' | 'sms';
  facts: NudgeFacts;
  /** Set false to force the reviewed template */
  useLlm?: boolean;
}

export interface Composed {
  /** message text, still containing the literal {rider} placeholder where the Rider is named */
  text: string;
  generatedBy: 'gemini' | 'groq' | 'template';
  rejected?: string;
}

export const RIDER = '{rider}';

const PURPOSE: Record<NudgeTrigger, string> = {
  welcome: 'welcoming a new Buddy and explaining how Waka Go works',
  reminder: 'a reminder to the Buddy about pending checklist steps for the person they are bringing to vote',
  checklist: 'introducing a checklist step the Buddy should complete for the person they are bringing',
  risk_alert: 'a polling unit risk briefing so the Buddy and their Rider can plan to arrive early',
  status_update: 'a live update about the status of the polling unit on election day, for the Buddy to relay to their Rider',
  escalation: 'telling the Buddy that their polling unit has not started and observers have been alerted, encouraging them to stay',
};

/**
 * Time-critical election-day messages always use the reviewed template: they
 * go out to every Buddy of a unit at once and must not wait on an LLM.
 * The welcome is an explanation that must read exactly as written.
 */
const TEMPLATE_ONLY_TRIGGERS: NudgeTrigger[] = ['status_update', 'escalation', 'welcome'];

export function llmAllowed(trigger: NudgeTrigger, language: Language): boolean {
  return !TEMPLATE_ONLY_TRIGGERS.includes(trigger) && llmLanguages.has(language);
}

export function systemPrompt(language: Language, literacy: LiteracyLevel, channel: 'whatsapp' | 'sms'): string {
  return [
    'You write short logistics messages for Waka Go, a strictly NON-PARTISAN Nigerian voter support service.',
    `Write ONLY in ${LANGUAGE_NAMES[language]}.`,
    language === 'pcm'
      ? 'Nigerian Pidgin is NOT standard English: use Pidgin grammar and words, e.g. "Make sure say you reach the unit early", "Abeg carry your PVC", "no forget", "e don", "wetin", "una".'
      : '',
    literacy === 'simplified'
      ? 'Use very simple, everyday words a person with low literacy will understand. No jargon.'
      : 'Use clear, friendly, plain language.',
    channel === 'sms' ? 'Output exactly ONE short sentence, under 150 characters.' : 'Output at most TWO short sentences.',
    'State only the facts you are given. Never invent or change times, numbers, places or phone numbers; copy them exactly.',
    'Never mention any political party, candidate, office holder, campaign, result or who to vote for.',
    'The reader IS the Buddy: speak to them directly as "you". Never write "the Buddy" or "the Rider".',
    `To refer to the person they are bringing to vote, write the placeholder ${RIDER} exactly; never invent a name.`,
    'Output only the message text: no quotes, no greeting labels, no emojis, no links.',
  ]
    .filter(Boolean)
    .join(' ');
}

const safeFacts = (facts: NudgeFacts) => {
  const { riderName: _omit, ...safe } = facts; // the Rider's name never leaves our servers
  return safe;
};

export function userPrompt(trigger: NudgeTrigger, facts: NudgeFacts): string {
  return `Purpose: ${PURPOSE[trigger]}.\nFacts (JSON): ${JSON.stringify(safeFacts(facts))}`;
}

function templateVars(f: NudgeFacts, rider: string) {
  return {
    rider,
    unit: f.unitName,
    score: f.score,
    reasons: f.reasons?.join('; '),
    arrival: f.arrival,
    time: f.time,
    item: f.item,
    deadline: f.deadline,
    office: f.office,
    bring: f.bring ?? 'PVC',
  };
}

/** Ordered parameter values for a Meta template (see templates.ts#metaTemplate). */
export function templateParams(vars: string[], facts: NudgeFacts): string[] {
  const v = templateVars(facts, facts.riderName || 'your Rider') as Record<string, string | number | undefined>;
  return vars.map((k) => String(v[k] ?? '-'));
}

export function renderTemplate(key: TemplateKey, language: Language, channel: 'whatsapp' | 'sms', facts: NudgeFacts, rider = facts.riderName || 'your Rider'): string {
  const t = TEMPLATES[key][language] ?? TEMPLATES[key].en;
  const text = fill(channel === 'sms' ? t.sms : t.wa, templateVars(facts, rider));
  return channel === 'sms' ? fitSms(text) : text;
}

/** Substitute the Rider's name for the placeholder (after validation and caching). */
export function personalise(text: string, riderName: string | null | undefined, language: Language): string {
  const name = riderName || (language === 'pcm' ? 'your person' : 'your Rider');
  return text.replaceAll(RIDER, name);
}

/** Clean raw LLM output and run every guardrail on it (shared with the evaluation CLI). */
export function checkLlmOutput(raw: string, facts: NudgeFacts, channel: 'whatsapp' | 'sms'): ValidationResult & { text: string } {
  const text = raw.replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const allowed = allowedDigitGroups([facts.score, facts.time, facts.arrival, facts.deadline, facts.office, facts.item, facts.unitName, ...(facts.reasons ?? [])]);
  // INEC unit names are full of abbreviations ("COMM. PRY. SCH."): drop their full stops so they
  // don't count as sentence ends. Only the full stops are removed; the words are still checked.
  let checked = text.replaceAll(RIDER, 'X');
  for (const f of [facts.unitName, facts.item, facts.office]) if (f && f.includes('.')) checked = checked.replaceAll(f, f.replace(/\./g, ''));
  return { text, ...validateMessage(checked, channel, allowed) };
}

const cacheKey = (i: ComposeInput) =>
  `nudgecache:${crypto
    .createHash('sha256')
    .update(JSON.stringify([i.trigger, i.templateKey, i.language, i.literacy, i.channel, safeFacts(i.facts)]))
    .digest('hex')}`;

const CACHE_TTL_SECONDS = 30 * 60;

/** Compose with {rider} still in place. Identical inputs reuse one LLM result for 30 minutes. */
export async function compose(input: ComposeInput): Promise<Composed> {
  const { trigger, templateKey, language, literacy, channel, facts } = input;
  const template = (): Composed => ({ text: renderTemplate(templateKey, language, channel, facts, RIDER), generatedBy: 'template' });

  if (input.useLlm === false || !llmAllowed(trigger, language)) return template();

  const key = cacheKey(input);
  const cached = await redis.get(key);
  if (cached) {
    await recordLlm('cache_hit');
    return JSON.parse(cached) as Composed;
  }

  let result: Composed;
  const out = await generate(systemPrompt(language, literacy, channel), userPrompt(trigger, facts));
  if (!out) {
    result = template();
  } else {
    const { text: cleaned, ...v } = checkLlmOutput(out.text, facts, channel);
    if (v.ok) result = { text: cleaned, generatedBy: out.provider };
    else {
      await recordLlm('rejected');
      result = { ...template(), rejected: v.reason };
    }
  }
  await redis.set(key, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
  return result;
}
