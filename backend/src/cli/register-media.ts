/**
 * Register generated audio guides (tools/audio/generate_audio.py) as media assets.
 *
 *   npm run media:register -- --manifest ../audio-out/manifest.json --base-url https://cdn.example.org/wakago-audio
 *
 * Replaces any existing audio asset for the same topic and language.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Language } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

const { values } = parseArgs({ options: { manifest: { type: 'string' }, 'base-url': { type: 'string' }, ext: { type: 'string' } } });
const TOPICS = new Set(['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights']);
const LANGS = new Set(['en', 'pcm', 'ha', 'yo', 'ig']);

interface Item { file: string; language: string; topic: string; durationS?: number; voice?: string; reviewedBy?: string }

async function main() {
  if (!values.manifest || !values['base-url']) throw new Error('--manifest and --base-url are required');
  const base = values['base-url'].replace(/\/$/, '');
  if (!/^https:\/\//.test(base)) throw new Error('--base-url must be https');
  const items = JSON.parse(readFileSync(values.manifest, 'utf8')) as Item[];
  let n = 0;
  for (const it of items) {
    if (!TOPICS.has(it.topic) || !LANGS.has(it.language)) {
      console.warn(`skipped ${it.file}: unknown topic or language`);
      continue;
    }
    const file = values.ext ? it.file.replace(/\.[a-z0-9]+$/i, `.${values.ext}`) : it.file;
    const language = it.language as Language;
    await prisma.$transaction([
      prisma.mediaAsset.deleteMany({ where: { kind: 'audio', topic: it.topic, language } }),
      prisma.mediaAsset.create({
        data: { kind: 'audio', topic: it.topic, language, title: `${it.topic.replace(/_/g, ' ')} (${language})`, url: `${base}/${file}`, durationS: it.durationS, reviewedBy: it.reviewedBy },
      }),
    ]);
    n++;
  }
  console.log(`Registered ${n} audio guides.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
