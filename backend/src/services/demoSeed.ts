/**
 * Pilot seed on REAL INEC geography: every ward and polling unit in Nnewi South
 * and Nnewi North LGAs, Anambra (30 wards, 615 units) with INEC codes, names
 * and GPS from data/inec/polling-units.csv.gz. Plus the §14 demo cast:
 *   Emeka (Buddy, 08031234567) -> Mama Chioma (Rider, no PVC)
 *   Corporal Bello (verified corps reporter, 08051234567, USSD PIN 123456)
 *     at PU 04-15-13-001, Umuezeani Village Hall I, Ukpor I ward
 *   Admin dashboard user 08000000001
 *
 * NOT real: the people, and the ward statistics (registered voters, PVC
 * collected, past turnout) and unit risk history. Registered voters and
 * distances come from the hackathon organisers' synthetic pack
 * (data/synthetic/polling_units_synthetic.csv, South East rows); the rest is
 * drawn from a seeded random generator. INEC does not publish these
 * per ward/unit as open data; load official figures through
 * PATCH /v1/admin/wards/:code and POST /v1/admin/import/units before the pilot.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { encryptPhone, hashPhone, hashPin } from '../lib/crypto.js';
import { snapshotBaselines } from './reportCard.js';
import { CHECKLIST_ITEMS } from './templates.js';
import { pvcCoverage, readinessScore } from './scoring.js';
import { importInecUnits, readInecUnits } from './inecData.js';
import { wardBoundaries } from './wardBoundaries.js';

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

export const DEMO_ELECTION_DATE = process.env.DEMO_ELECTION_DATE ?? '2027-02-20';
const ELECTION_DATE = DEMO_ELECTION_DATE;
/** Changing this name makes staging reset its demo data on the next deploy (see cli/seed-if-empty.ts). */
export const DEMO_ELECTION_NAME = 'Mock General Election (demo)';

const SYNTHETIC_UNITS_FILE = fileURLToPath(new URL('../../data/synthetic/polling_units_synthetic.csv', import.meta.url));

/** Unit attributes from the organisers' synthetic pack (fictional SIM-##### units), South East zone. */
function syntheticUnitAttributes(): { registeredVoters: number; distanceKm: number }[] {
  const [header, ...rows] = readFileSync(SYNTHETIC_UNITS_FILE, 'utf8').trim().split('\n');
  const cols = header!.split(',');
  const at = (name: string) => cols.indexOf(name);
  return rows
    .map((r) => r.split(','))
    .filter((r) => r[at('zone')] === 'South East')
    .map((r) => ({ registeredVoters: Number(r[at('registered_voters')]), distanceKm: Number(r[at('distance_to_lga_hq_km')]) }));
}

/** 14 days before the election, but never already past (a demo date can be days away). */
function demoPvcDeadline(now = new Date()): Date {
  const election = new Date(ELECTION_DATE).getTime();
  const soonest = Math.min(now.getTime() + 3 * 86400000, election);
  return new Date(Math.max(election - 14 * 86400000, soonest));
}

const PILOT_LGAS = ['Nnewi South', 'Nnewi North'];
const STORY_WARD = '04-15-13'; // Ukpor I
const STORY_UNIT = '04-15-13-001'; // Umuezeani Village Hall I

/** Fallback boundary around a ward's units, for wards outside the GRID3 file. */
function square(lat: number, lng: number, d = 0.012) {
  return { type: 'Polygon', coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]] };
}

/**
 * reset=true wipes every table first (local dev and tests: `npm run db:seed`).
 * reset=false only seeds an empty database and never deletes anything (SEED_DEMO on a hosted staging deploy).
 */
export async function seedDemo({ reset }: { reset: boolean }) {
  if (!reset && (await prisma.ward.count()) > 0) {
    console.log('Database already has data; demo seed skipped.');
    return;
  }
  if (reset) console.log('Resetting tables...');
  await prisma.$transaction([
    prisma.fundDisbursement.deleteMany(), prisma.fundContribution.deleteMany(), prisma.sponsor.deleteMany(),
    prisma.wardReportCard.deleteMany(), prisma.wardResult.deleteMany(), prisma.escalationLog.deleteMany(),
    prisma.unitStatus.deleteMany(), prisma.unitElectionState.deleteMany(), prisma.nudge.deleteMany(), prisma.assistRequest.deleteMany(),
    prisma.checklistItem.deleteMany(), prisma.rider.deleteMany(), prisma.buddy.deleteMany(),
    prisma.fieldReporter.deleteMany(), prisma.volunteer.deleteMany(), prisma.observerContact.deleteMany(),
    prisma.pollingUnit.deleteMany(), prisma.ward.deleteMany(), prisma.election.deleteMany(),
    prisma.staffUser.deleteMany(), prisma.mediaAsset.deleteMany(),
  ]);

  const election = await prisma.election.create({
    data: {
      name: DEMO_ELECTION_NAME,
      date: new Date(ELECTION_DATE),
      pollOpenTime: '08:30',
      escalationThreshold: '10:00',
      pvcCollectionDeadline: demoPvcDeadline(),
      isActive: true,
      activatedAt: new Date(),
    },
  });

  // historical election for the report-card trend
  const past = await prisma.election.create({ data: { name: 'General Election 2023', date: new Date('2023-02-25'), isActive: false } });

  // real wards and polling units
  const real = readInecUnits({ state: 'Anambra', lga: PILOT_LGAS });
  await importInecUnits(real);
  const wards = await prisma.ward.findMany({ where: { lga: { in: PILOT_LGAS } }, include: { units: true }, orderBy: { inecWardCode: 'asc' } });

  const synthetic = syntheticUnitAttributes();
  let unitCounter = 0;
  for (const ward of wards) {
    // ILLUSTRATIVE figures until INEC's ward-level numbers are loaded
    const isStoryWard = ward.inecWardCode === STORY_WARD;
    const attrs = ward.units.map((_, i) => synthetic[(unitCounter + i) % synthetic.length]!);
    const registered = attrs.reduce((sum, a) => sum + a.registeredVoters, 0);
    const coverage = isStoryWard ? 0.61 : 0.55 + rand() * 0.4;
    const turnout = 25 + rand() * 25;
    const pts = ward.units.filter((u) => u.lat != null && u.lng != null);
    const lat = pts.reduce((s, u) => s + u.lat!, 0) / Math.max(1, pts.length);
    const lng = pts.reduce((s, u) => s + u.lng!, 0) / Math.max(1, pts.length);

    let relocated = 0;
    for (const [i, unit] of ward.units.entries()) {
      unitCounter++;
      const isStoryUnit = unit.inecPuCode === STORY_UNIT;
      const moved = !isStoryUnit && rand() < 0.03;
      if (moved) relocated++;
      await prisma.pollingUnit.update({
        where: { id: unit.id },
        data: {
          distanceToCollationKm: isStoryUnit ? 12 : attrs[i]!.distanceKm,
          histLateOpeningRate: isStoryUnit ? 0.3 : Math.round(rand() * 0.6 * 100) / 100,
          bvasFailuresPrior: isStoryUnit ? 2 : Math.floor(rand() * rand() * 3),
          floodedPrior: isStoryUnit ? true : rand() < 0.15,
          insecurityLevel: isStoryUnit ? 0 : Math.round(rand() * rand() * 100) / 100,
          relocated: moved,
          relocationNotice: moved ? 'Moved to the nearby primary school hall' : null,
        },
      });
    }
    await prisma.ward.update({
      where: { id: ward.id },
      data: {
        registeredVoters: registered,
        pvcCollectedEst: Math.round(registered * coverage),
        historicalTurnoutPct: Math.round(turnout * 10) / 10,
        inecOfficePhone: '+2348000000099',
        boundary: wardBoundaries().get(ward.inecWardCode) ?? (pts.length ? square(lat, lng) : undefined),
        relocatedUnitCount: relocated,
        pvcCoveragePct: pvcCoverage(registered, Math.round(registered * coverage)),
        readinessScore: readinessScore({ registeredVoters: registered, pvcCollectedEst: Math.round(registered * coverage), historicalTurnoutPct: turnout, unitCount: ward.units.length, relocatedUnitCount: relocated }),
      },
    });

    // a past report card so the trend chart has something to show
    const pastScore = 40 + rand() * 40;
    await prisma.wardReportCard.create({
      data: { wardId: ward.id, electionId: past.id, readinessScore: pastScore, avgOpeningMinutes: 60 + rand() * 90, turnoutPct: turnout, score: Math.round(pastScore * 10) / 10, band: pastScore >= 80 ? 'green' : pastScore >= 65 ? 'amber' : 'red', unitsTotal: ward.units.length, unitsOpened: ward.units.length },
    });

    await prisma.volunteer.create({
      data: { phoneHash: hashPhone(`0907000${String(unitCounter).padStart(4, '0')}`), phoneEnc: encryptPhone(`0907000${String(unitCounter).padStart(4, '0')}`), name: `Coordinator ${ward.name}`, wardId: ward.id, assistTypes: ['physical', 'audio', 'nsl'], trained: true, isCoordinator: true },
    });
  }

  const storyWard = await prisma.ward.findUniqueOrThrow({ where: { inecWardCode: STORY_WARD } });
  const storyUnit = await prisma.pollingUnit.findUniqueOrThrow({ where: { inecPuCode: STORY_UNIT } });

  // --- demo cast ---
  const emeka = await prisma.buddy.create({
    data: { phoneHash: hashPhone('08031234567'), phoneEnc: encryptPhone('08031234567'), name: 'Emeka', wardId: storyWard.id, unitId: storyUnit.id, languagePref: 'pcm', literacyLevel: 'standard', pvcConfirmed: true, consentAt: new Date() },
  });
  const chioma = await prisma.rider.create({
    data: { buddyId: emeka.id, wardId: storyWard.id, unitId: storyUnit.id, name: 'Mama Chioma', pvcStatus: 'uncollected', assistNeeded: false, releaseCode: 'CHIOMA' },
  });
  await prisma.checklistItem.createMany({ data: CHECKLIST_ITEMS.map((i) => ({ key: i.key, label: i.label, riderId: chioma.id, dueAt: election.pvcCollectionDeadline })) });

  await prisma.fieldReporter.create({
    data: { phoneHash: hashPhone('08051234567'), phoneEnc: encryptPhone('08051234567'), name: 'Corporal Bello', role: 'corps', unitId: storyUnit.id, verified: true, pinHash: hashPin('123456') },
  });

  await prisma.staffUser.create({ data: { phoneHash: hashPhone('08000000001'), name: 'Demo Admin', organisation: 'Waka Go', role: 'admin' } });
  await prisma.staffUser.create({ data: { phoneHash: hashPhone('08000000002'), name: 'Demo CSO Desk', organisation: 'Partner CSO (demo)', role: 'cso' } });

  await prisma.observerContact.createMany({
    data: [
      { organisation: 'INEC Ward Desk (demo)', kind: 'inec', wardId: storyWard.id, phoneEnc: encryptPhone('08000000010') },
      { organisation: 'Partner CSO Situation Room (demo)', kind: 'cso', email: 'situation-room@example.org' },
    ],
  });

  // audio guides: the real files from `npm run audio:yarngpt` where they exist, placeholders otherwise
  const manifestPath = fileURLToPath(new URL('../../public/audio/manifest.json', import.meta.url));
  const generated: { file: string; language: string; topic: string; reviewedBy?: string }[] = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
  const audioBase = `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/audio`;
  const topics = ['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights'];
  for (const topic of topics) {
    for (const language of ['en', 'pcm', 'ha', 'yo', 'ig'] as const) {
      const real = generated.find((g) => g.topic === topic && g.language === language);
      const url = real ? `${audioBase}/${real.file}` : `https://media.example.org/audio/${language}/${topic}.mp3`;
      await prisma.mediaAsset.create({ data: { kind: 'audio', topic, language, title: `${topic.replace(/_/g, ' ')} (${language})`, url, reviewedBy: real?.reviewedBy } });
    }
    await prisma.mediaAsset.create({ data: { kind: 'nsl_video', topic, title: `${topic.replace('_', ' ')} (NSL)`, url: `https://media.example.org/nsl/${topic}.mp4` } });
  }

  const sponsor = await prisma.sponsor.create({ data: { name: 'Demo Foundation' } });
  await prisma.fundContribution.create({ data: { sponsorId: sponsor.id, amountNgn: 5_000_000, note: 'Last Mile Fund seed pledge' } });

  // campaign-start baselines for the Last Mile Fund (what activating an election does)
  await snapshotBaselines(election);

  console.log(`Seeded ${unitCounter} real polling units in ${wards.length} wards. Active election ${election.date.toISOString().slice(0, 10)}.`);
}

