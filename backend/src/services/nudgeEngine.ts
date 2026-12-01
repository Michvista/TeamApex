/**
 * Multilingual Nudge Engine (Build Doc §7.2).
 *
 * Gemini (primary) -> Groq (fallback) -> reviewed template. Every LLM output
 * is validated (non-partisan blocklist, length, no links/numbers we did not
 * supply) before it can be dispatched. Rider names are NEVER sent to the LLM:
 * the model sees the literal placeholder {rider} which we substitute after.
 */
import type { Language, LiteracyLevel, NudgeTrigger } from '@prisma/client';
import { generate } from '../providers/llm.js';
import { smsLimitFor } from '../providers/sms.js';
import { fill, LANGUAGE_NAMES, TEMPLATES, type TemplateKey } from './templates.js';

// --- Non-partisan blocklist -------------------------------------------------
/** Matched case-sensitively as whole words (short acronyms collide with normal words otherwise). */
const BLOCK_ACRONYMS = ['APC', 'PDP', 'LP', 'NNPP', 'APGA', 'ADC', 'SDP', 'YPP', 'ADP', 'PRP', 'ZLP', 'AAC', 'APM', 'BP', 'NRM', 'APP', 'AA'];
/** Matched case-insensitively. */
const BLOCK_TERMS = [
  'all progressives congress',
  'peoples democratic party',
  "people's democratic party",
  'labour party',
  'new nigeria peoples party',
  'all progressives grand alliance',
  'african democratic congress',
  'social democratic party',
  'tinubu',
  'atiku',
  'kwankwaso',
  'shettima',
  'peter obi',
  'obidient',
  'jagaban',
  'vote for',
  'vote against',
  'do not vote',
  "don't vote",
  'candidate',
  'party',
  'campaign',
  'rigging',
  'rigged',
  'rig the',
  'winner',
  'manifesto',
  'aspirant',
  'governor',
  'senator',
  'president',
  'thumbprint for',
  'dibo fun', // yo: vote for
  'zabi', // ha: choose (as in "choose X")
  'tuo vootu',
];

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

export function checkBlocklist(text: string): ValidationResult {
  for (const a of BLOCK_ACRONYMS) {
    if (new RegExp(`(^|[^A-Za-z])${a}([^A-Za-z]|$)`).test(text)) return { ok: false, reason: `blocked term "${a}"` };
  }
  const lower = text.toLowerCase();
  for (const t of BLOCK_TERMS) {
    if (lower.includes(t)) return { ok: false, reason: `blocked term "${t}"` };
  }
  return { ok: true };
}

const sentenceCount = (t: string) => t.split(/[.!?]+(\s|$)/).filter((s) => s.trim().length > 1).length;

export function validateMessage(text: string, channel: 'whatsapp' | 'sms', allowedNumbers: string[] = []): ValidationResult {
  const bl = checkBlocklist(text);
  if (!bl.ok) return bl;
  if (/https?:\/\/|www\./i.test(text)) return { ok: false, reason: 'contains a link' };
  const numbers = text.match(/\+?\d[\d\s-]{6,}\d/g) ?? [];
  if (numbers.some((n) => !allowedNumbers.some((a) => n.replace(/\D/g, '').includes(a.replace(/\D/g, ''))))) {
    return { ok: false, reason: 'contains an unexpected phone number' };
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
  /** Set false to skip the LLM (e.g. bulk alerts while rate limited) */
  useLlm?: boolean;
}

export interface Composed {
  text: string;
  generatedBy: 'gemini' | 'groq' | 'template';
  rejected?: string;
}

const PURPOSE: Record<NudgeTrigger, string> = {
  reminder: 'a reminder to the Buddy about a pending checklist step for the person they are bringing to vote',
  checklist: 'introducing a checklist step the Buddy should complete for the person they are bringing',
  risk_alert: 'a polling unit risk briefing so the Buddy and their Rider can plan to arrive early',
  status_update: 'a live update about the status of the polling unit on election day, for the Buddy to relay to their Rider',
  escalation: 'telling the Buddy that their polling unit has not started and observers have been alerted, encouraging them to stay',
};

export function systemPrompt(language: Language, literacy: LiteracyLevel, channel: 'whatsapp' | 'sms'): string {
  return [
    'You write short logistics messages for Waka Go, a strictly NON-PARTISAN Nigerian voter support service.',
    `Write ONLY in ${LANGUAGE_NAMES[language]}.`,
    literacy === 'simplified'
      ? 'Use very simple, everyday words a person with low literacy will understand. No jargon.'
      : 'Use clear, friendly, plain language.',
    channel === 'sms'
      ? 'Output exactly ONE short sentence, under 150 characters.'
      : 'Output at most TWO short sentences.',
    'State only the facts you are given. Never invent times, numbers, places or phone numbers.',
    'Never mention any political party, candidate, office holder, campaign, result or who to vote for.',
    'If you refer to the person being brought to vote, write the placeholder {rider} exactly; never invent a name.',
    'Output only the message text: no quotes, no greeting labels, no emojis, no links.',
  ].join(' ');
}

export function userPrompt(trigger: NudgeTrigger, facts: NudgeFacts): string {
  const { riderName: _omit, ...safe } = facts; // the Rider's name never leaves our servers
  return `Purpose: ${PURPOSE[trigger]}.\nFacts (JSON): ${JSON.stringify(safe)}`;
}

function templateVars(f: NudgeFacts) {
  return {
    rider: f.riderName || 'your Rider',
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

export function renderTemplate(key: TemplateKey, language: Language, channel: 'whatsapp' | 'sms', facts: NudgeFacts): string {
  const t = TEMPLATES[key][language] ?? TEMPLATES[key].en;
  let text = fill(channel === 'sms' ? t.sms : t.wa, templateVars(facts));
  if (channel === 'sms') {
    const limit = smsLimitFor(text);
    if (text.length > limit) text = `${text.slice(0, limit - 1)}…`.slice(0, limit);
  }
  return text;
}

export async function compose(input: ComposeInput): Promise<Composed> {
  const { trigger, templateKey, language, literacy, channel, facts } = input;
  const allowed = facts.office ? [facts.office] : [];
  let rejected: string | undefined;

  if (input.useLlm !== false) {
    const out = await generate(systemPrompt(language, literacy, channel), userPrompt(trigger, facts));
    if (out) {
      const cleaned = out.text.replace(/^["'“”]+|["'“”]+$/g, '').trim();
      const withName = cleaned.replaceAll('{rider}', facts.riderName || (language === 'pcm' ? 'your person' : 'your Rider'));
      const v = validateMessage(withName, channel, allowed);
      // validate the raw output too, so a Rider genuinely named "Obi" never trips or bypasses the filter
      const vRaw = validateMessage(cleaned.replaceAll('{rider}', 'X'), channel, allowed);
      if (vRaw.ok) return { text: withName, generatedBy: out.provider };
      rejected = vRaw.reason ?? v.reason;
    }
  }
  return { text: renderTemplate(templateKey, language, channel, facts), generatedBy: 'template', rejected };
}
