/**
 * Safe fallback templates, used when no LLM is configured, when the LLM fails,
 * or when its output fails validation (blocklist / length).
 *
 * en + pcm written in-house. ha / yo / ig are DRAFTS and MUST be reviewed by
 * native speakers before the pilot (Build Doc §7.3). They avoid diacritics so
 * they stay GSM-7 for SMS.
 *
 * Placeholders: {rider} {unit} {score} {reasons} {arrival} {time} {item} {deadline} {office} {bring}
 */
import type { Language } from '@prisma/client';
import { env } from '../config/env.js';
import { reviewedFiles, reviewedText } from './i18n.js';

export type TemplateKey =
  | 'welcome'
  | 'checklist_intro'
  | 'reminder'
  | 'risk_alert'
  | 'status_materials_arrived'
  | 'status_bvas_ok'
  | 'status_voting_started'
  | 'status_problem'
  | 'stalled'
  | 'escalation'
  | 'otp';

type Variants = { wa: string; sms: string };
type Table = Record<TemplateKey, Record<Language, Variants>>;

export const TEMPLATES: Table = {
  // ha / yo / ig: English until reviewed translations exist (npm run i18n:translate, then native-speaker review)
  welcome: {
    en: { wa: "Welcome to Waka Go! You are now a Buddy.\n\nA Buddy helps one person they know get to vote: a parent, neighbour or friend who might not make it alone. That person is your Rider. Your Rider does not need WhatsApp; you stay in touch the normal way.\n\nOn this chat you will get:\n- Steps to get your Rider ready (PVC, polling unit). Reply 1 when done, 2 if you need help.\n- A briefing 2 days before the election on when to go.\n- Live updates from your Rider's polling unit on election day.\n\nNext: add your Rider in the Waka Go app. Send HELP any time to see this again.", sms: 'Waka Go: You are now a Buddy. Add the person you will help to vote (your Rider) in the app.' },
    pcm: { wa: "Welcome to Waka Go! You don become Buddy.\n\nBuddy na person wey go help one person wey e know reach where dem dey vote: your mama, papa, neighbour or friend wey fit no go alone. That person na your Rider. Your Rider no need WhatsApp; una go dey yarn the normal way.\n\nFor this chat you go dey get:\n- Wetin you go do make your Rider ready (PVC, polling unit). Reply 1 when you don do am, 2 if you need help.\n- Briefing 2 days before election on when una go comot.\n- Live update from your Rider polling unit for election day.\n\nNext: add your Rider for Waka Go app. Send HELP anytime to see this message again.", sms: 'Waka Go: You don become Buddy. Add the person wey you go help vote (your Rider) for the app.' },
    ha: { wa: "Welcome to Waka Go! You are now a Buddy.\n\nA Buddy helps one person they know get to vote: a parent, neighbour or friend who might not make it alone. That person is your Rider. Your Rider does not need WhatsApp; you stay in touch the normal way.\n\nOn this chat you will get:\n- Steps to get your Rider ready (PVC, polling unit). Reply 1 when done, 2 if you need help.\n- A briefing 2 days before the election on when to go.\n- Live updates from your Rider's polling unit on election day.\n\nNext: add your Rider in the Waka Go app. Send HELP any time to see this again.", sms: 'Waka Go: You are now a Buddy. Add the person you will help to vote (your Rider) in the app.' },
    yo: { wa: "Welcome to Waka Go! You are now a Buddy.\n\nA Buddy helps one person they know get to vote: a parent, neighbour or friend who might not make it alone. That person is your Rider. Your Rider does not need WhatsApp; you stay in touch the normal way.\n\nOn this chat you will get:\n- Steps to get your Rider ready (PVC, polling unit). Reply 1 when done, 2 if you need help.\n- A briefing 2 days before the election on when to go.\n- Live updates from your Rider's polling unit on election day.\n\nNext: add your Rider in the Waka Go app. Send HELP any time to see this again.", sms: 'Waka Go: You are now a Buddy. Add the person you will help to vote (your Rider) in the app.' },
    ig: { wa: "Welcome to Waka Go! You are now a Buddy.\n\nA Buddy helps one person they know get to vote: a parent, neighbour or friend who might not make it alone. That person is your Rider. Your Rider does not need WhatsApp; you stay in touch the normal way.\n\nOn this chat you will get:\n- Steps to get your Rider ready (PVC, polling unit). Reply 1 when done, 2 if you need help.\n- A briefing 2 days before the election on when to go.\n- Live updates from your Rider's polling unit on election day.\n\nNext: add your Rider in the Waka Go app. Send HELP any time to see this again.", sms: 'Waka Go: You are now a Buddy. Add the person you will help to vote (your Rider) in the app.' },
  },
  checklist_intro: {
    en: { wa: 'Thank you for bringing {rider}! First step: {item}. Reply when done.', sms: 'Waka Go: Thanks for bringing {rider}. Step 1: {item}.' },
    pcm: { wa: 'Tank you say you go carry {rider} come! First tin: {item}. Reply when you don do am.', sms: 'Waka Go: Tank you. {rider} first step: {item}.' },
    ha: { wa: 'Na gode da za ka kawo {rider}! Mataki na farko: {item}.', sms: 'Waka Go: {rider} mataki 1: {item}' },
    yo: { wa: 'E se pe e o mu {rider} wa! Igbese akoko: {item}.', sms: 'Waka Go: {rider} igbese 1: {item}' },
    ig: { wa: 'Daalu maka ikpota {rider}! Nzọ mbu: {item}.', sms: 'Waka Go: {rider} nzo 1: {item}' },
  },
  reminder: {
    en: { wa: 'Reminder for {rider}: {item}. Deadline is {deadline}.', sms: 'Waka Go: {rider} - {item}. Deadline {deadline}.' },
    pcm: { wa: 'Remember for {rider}: {item}. Last day na {deadline}.', sms: 'Waka Go: {rider} - {item}. Last day {deadline}.' },
    ha: { wa: 'Tunatarwa ga {rider}: {item}. Ranar karshe {deadline}.', sms: 'Waka Go: {rider} {item} kafin {deadline}' },
    yo: { wa: 'Iranti fun {rider}: {item}. Ojo ipari ni {deadline}.', sms: 'Waka Go: {rider} {item} ki {deadline}' },
    ig: { wa: 'Ncheta maka {rider}: {item}. Ubochi ikpeazu bu {deadline}.', sms: 'Waka Go: {rider} {item} tupu {deadline}' },
  },
  risk_alert: {
    en: { wa: "Polling unit risk for {rider} is {score}/100: {reasons}. Go early, by {arrival}, and bring {bring}.", sms: 'Waka Go: PU risk {score}/100. Go by {arrival}. Bring PVC.' },
    pcm: { wa: 'Your PU risk na {score}/100: {reasons}. Go early, by {arrival}, carry {bring}.', sms: 'Waka Go: PU risk {score}/100. Go by {arrival}. Carry PVC.' },
    ha: { wa: 'Hadarin rumfar zabe {score}/100: {reasons}. Ku tafi da wuri, kafin {arrival}. Ku dauki {bring}.', sms: 'Waka Go: Hadari {score}/100. Tafi kafin {arrival}' },
    yo: { wa: 'Ewu ibudo idibo je {score}/100: {reasons}. E lo ni kutukutu, ki {arrival}. E mu {bring}.', sms: 'Waka Go: Ewu {score}/100. Lo ki {arrival}' },
    ig: { wa: 'Ihe egwu ebe ntuli aka bu {score}/100: {reasons}. Gaa n\'oge, tupu {arrival}. Were {bring}.', sms: 'Waka Go: Egwu {score}/100. Gaa tupu {arrival}' },
  },
  status_materials_arrived: {
    en: { wa: 'Materials have arrived at your PU ({time}). Voting should start soon, hold on.', sms: 'Waka Go: Materials arrived at your PU {time}. Hold on.' },
    pcm: { wa: 'Materials don land for your PU ({time}). Hold on small, voting go soon start.', sms: 'Waka Go: Materials don land {time}. Hold on small.' },
    ha: { wa: 'Kayan zabe sun iso rumfar ku ({time}). Ku dan jira.', sms: 'Waka Go: Kayan zabe sun iso {time}' },
    yo: { wa: 'Awon ohun elo idibo ti de ({time}). E duro die.', sms: 'Waka Go: Ohun elo ti de {time}' },
    ig: { wa: 'Ngwa ntuli aka eruola ({time}). Chere ntakiri.', sms: 'Waka Go: Ngwa eruola {time}' },
  },
  status_bvas_ok: {
    en: { wa: 'BVAS is working at your PU ({time}). Voting is about to start.', sms: 'Waka Go: BVAS working at your PU {time}.' },
    pcm: { wa: 'BVAS dey work for your PU ({time}). Voting don near.', sms: 'Waka Go: BVAS dey work {time}.' },
    ha: { wa: 'BVAS na aiki a rumfar ku ({time}).', sms: 'Waka Go: BVAS na aiki {time}' },
    yo: { wa: 'BVAS n sise ni ibudo yin ({time}).', sms: 'Waka Go: BVAS n sise {time}' },
    ig: { wa: 'BVAS na-aru oru n\'ebe unu ({time}).', sms: 'Waka Go: BVAS na-aru {time}' },
  },
  status_voting_started: {
    en: { wa: 'Voting has started at your PU! Time to go and cast your vote.', sms: 'Waka Go: Voting has started at your PU. Time to go!' },
    pcm: { wa: 'Voting don start for your PU! Time to go cast your vote.', sms: 'Waka Go: Voting don start for your PU. Time to go!' },
    ha: { wa: 'An fara zabe a rumfar ku! Lokaci ya yi.', sms: 'Waka Go: An fara zabe. Ku tafi!' },
    yo: { wa: 'Idibo ti bere ni ibudo yin! Akoko to.', sms: 'Waka Go: Idibo ti bere. E lo!' },
    ig: { wa: 'Ntuli aka amalitela! Oge eruola.', sms: 'Waka Go: Ntuli aka amalitela. Gaa!' },
  },
  status_problem: {
    en: { wa: 'A problem was reported at your PU ({time}) and observers have been alerted. Stay calm and wait for an update.', sms: 'Waka Go: Problem reported at your PU {time}. Wait for update.' },
    pcm: { wa: 'Wahala small dey your PU ({time}). We don tell observers. Hold on, we go update you.', sms: 'Waka Go: Wahala dey your PU {time}. We go update you.' },
    ha: { wa: 'An samu matsala a rumfar ku ({time}). Ku jira labari.', sms: 'Waka Go: Matsala {time}. Ku jira' },
    yo: { wa: 'Isoro wa ni ibudo yin ({time}). E duro de iroyin.', sms: 'Waka Go: Isoro {time}. E duro' },
    ig: { wa: 'Enwere nsogbu ({time}). Chere ozi ozo.', sms: 'Waka Go: Nsogbu {time}. Chere' },
  },
  stalled: {
    en: { wa: "Your PU hasn't started yet. You're not alone, we know. Hold on, we will update you. Things often move by {time}.", sms: 'Waka Go: PU not started yet. We know. Hold on till {time}.' },
    pcm: { wa: 'Your PU never start. No be only you, we know. Hold on small, we go update you. Things dey usually move by {time}.', sms: 'Waka Go: PU never start. We know. Hold on till {time}.' },
    ha: { wa: 'Rumfar ku ba ta fara ba tukuna. Mun sani. Ku dan jira.', sms: 'Waka Go: Ba a fara ba. Ku jira' },
    yo: { wa: 'Ibudo yin ko tii bere. A mo. E duro die.', sms: 'Waka Go: Ko tii bere. E duro' },
    ig: { wa: 'Ebe unu amalitebeghi. Anyi ma. Chere ntakiri.', sms: 'Waka Go: Amalitebeghi. Chere' },
  },
  escalation: {
    en: { wa: 'Your PU has not started. We have alerted INEC and accredited observers ({time}). Hold on.', sms: 'Waka Go: PU not started. INEC observers alerted {time}.' },
    pcm: { wa: 'Your PU never start. We don alert INEC and observers ({time}). Hold on small.', sms: 'Waka Go: PU never start. Observers don hear {time}.' },
    ha: { wa: 'Ba a fara ba. Mun sanar da INEC da masu sa ido ({time}).', sms: 'Waka Go: Mun sanar da INEC {time}' },
    yo: { wa: 'Ko tii bere. A ti so fun INEC ati awon alakiyesi ({time}).', sms: 'Waka Go: A ti so fun INEC {time}' },
    ig: { wa: 'Amalitebeghi. Anyi agwala INEC na ndi nlekota ({time}).', sms: 'Waka Go: Anyi agwala INEC {time}' },
  },
  otp: {
    en: { wa: 'Your Waka Go code is {code}. It expires in 5 minutes.', sms: 'Your Waka Go code is {code}. Expires in 5 min.' },
    pcm: { wa: 'Your Waka Go code na {code}. E go expire for 5 minutes.', sms: 'Your Waka Go code na {code}.' },
    ha: { wa: 'Lambar Waka Go: {code}', sms: 'Lambar Waka Go: {code}' },
    yo: { wa: 'Koodu Waka Go: {code}', sms: 'Koodu Waka Go: {code}' },
    ig: { wa: 'Koodu Waka Go: {code}', sms: 'Koodu Waka Go: {code}' },
  },
};

// Native-speaker-reviewed translations (data/i18n/*.json) replace the built-in drafts.
for (const [lang, file] of Object.entries(reviewedFiles()) as [Language, NonNullable<ReturnType<typeof reviewedFiles>[Language]>][]) {
  for (const [key, t] of Object.entries(file.templates ?? {})) {
    const row = TEMPLATES[key as TemplateKey]?.[lang];
    const en = TEMPLATES[key as TemplateKey]?.en;
    if (!row || !en) continue;
    row.wa = reviewedText(t.wa, en.wa) ?? row.wa;
    row.sms = reviewedText(t.sms, en.sms) ?? row.sms;
  }
}

export function fill(template: string, vars: Record<string, string | number | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] == null ? '' : String(vars[k]))).replace(/\s{2,}/g, ' ').trim();
}

export const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  pcm: 'Nigerian Pidgin',
  ha: 'Hausa',
  yo: 'Yoruba',
  ig: 'Igbo',
};

/** Checklist item definitions. Labels are English; nudges localise them via the LLM or show them as-is. */
export const CHECKLIST_ITEMS = [
  { key: 'pvc_status', label: "Confirm your Rider's PVC status (collected or not)" },
  { key: 'polling_unit', label: "Confirm your Rider's polling unit (check if it moved)" },
  { key: 'collection_deadline', label: 'Note the PVC collection deadline and plan a trip if needed' },
] as const;

export const ASSIST_CHECKLIST_ITEM = { key: 'assist_plan', label: 'Agree how your Rider will get help on the day (audio, sign language or a volunteer)' } as const;

// ---------------------------------------------------------------------------
// WhatsApp Message Templates (outside the 24h customer-service window)
// ---------------------------------------------------------------------------
/** Templates that carry the checklist's quick-reply buttons (Done / Need help). */
export const TEMPLATES_WITH_BUTTONS: TemplateKey[] = ['checklist_intro', 'reminder'];

const locales = () =>
  Object.fromEntries(env.WHATSAPP_TEMPLATE_LOCALES.split(',').map((p) => p.split(':').map((x) => x.trim()) as [string, string]));

export interface MetaTemplate {
  /** name to register in Meta Business Manager, e.g. wakago_status_voting_started_pcm */
  name: string;
  languageCode: string;
  /** body with {{1}}..{{n}} parameters, exactly as it must be submitted */
  body: string;
  /** fact names in parameter order */
  vars: string[];
  buttons: string[];
}

/**
 * The approved-template version of a reviewed template: same text, with each
 * {placeholder} turned into a numbered parameter. Submitting these bodies keeps
 * template and free-form messages identical.
 */
export function metaTemplate(key: TemplateKey, language: Language): MetaTemplate {
  const vars: string[] = [];
  const body = TEMPLATES[key][language].wa.replace(/\{(\w+)\}/g, (_, v: string) => {
    vars.push(v);
    return `{{${vars.length}}}`;
  });
  // Meta rejects a template body that ends with a variable, so those get a sign-off.
  const signed = /\}\}[\s.!]*$/.test(body) ? `${body} - Waka Go` : body;
  return {
    name: `${env.WHATSAPP_TEMPLATE_PREFIX}${key}_${language}`,
    languageCode: locales()[language] ?? 'en',
    body: signed,
    vars,
    buttons: TEMPLATES_WITH_BUTTONS.includes(key) ? ['Done', 'Need help'] : [],
  };
}
