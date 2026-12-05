/**
 * Demo / pilot seed: one state, 2 LGAs, 10 wards, 50 polling units (the
 * Build Doc §13 pilot shape) plus the §14 demo cast:
 *   Emeka (Buddy, 08031234567) -> Mama Chioma (Rider, no PVC)
 *   Corporal Bello (verified corps reporter, 08051234567, USSD PIN 123456) at PU 04-19-01-001
 *   Admin dashboard user 08000000001
 *
 * NOTE: ward / PU codes, coordinates and figures are SYNTHETIC demo data in
 * INEC's code format. Replace with INEC open data via POST /v1/admin/import/*.
 */
import { prisma } from '../src/lib/prisma.js';
import { encryptPhone, hashPhone, hashPin } from '../src/lib/crypto.js';
import { snapshotBaselines } from '../src/services/reportCard.js';
import { pvcCoverage, readinessScore } from '../src/services/scoring.js';



let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)]!;

const ELECTION_DATE = process.env.DEMO_ELECTION_DATE ?? '2027-02-20';

const LGAS = [
  { name: 'Nnewi South', code: '19', center: [5.96, 6.97], wards: ['Ukpor I', 'Ukpor II', 'Utuh', 'Osumenyi', 'Ekwulumili'] },
  { name: 'Nnewi North', code: '18', center: [6.02, 6.92], wards: ['Otolo I', 'Otolo II', 'Uruagu I', 'Umudim', 'Nnewichi'] },
];

function square(lat: number, lng: number, d = 0.012) {
  return { type: 'Polygon', coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]] };
}

async function main() {
  console.log('Resetting tables...');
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
      name: 'General Election (demo)',
      date: new Date(ELECTION_DATE),
      pollOpenTime: '08:30',
      escalationThreshold: '10:00',
      pvcCollectionDeadline: new Date(new Date(ELECTION_DATE).getTime() - 14 * 86400000),
      isActive: true,
      activatedAt: new Date(),
    },
  });

  // historical election for the report-card trend
  const past = await prisma.election.create({ data: { name: 'General Election 2023', date: new Date('2023-02-25'), isActive: false } });

  let unitCounter = 0;
  for (const lga of LGAS) {
    for (let w = 0; w < lga.wards.length; w++) {
      const wardCode = `04-${lga.code}-${String(w + 1).padStart(2, '0')}`;
      const isStoryWard = wardCode === '04-19-01';
      const registered = 4000 + Math.floor(rand() * 6000);
      const coverage = isStoryWard ? 0.61 : 0.55 + rand() * 0.4;
      const turnout = 25 + rand() * 25;
      const lat = lga.center[0]! + (w - 2) * 0.03;
      const lng = lga.center[1]! + (rand() - 0.5) * 0.05;
      const ward = await prisma.ward.create({
        data: {
          inecWardCode: wardCode,
          name: lga.wards[w]!,
          lga: lga.name,
          state: 'Anambra',
          registeredVoters: registered,
          pvcCollectedEst: Math.round(registered * coverage),
          historicalTurnoutPct: Math.round(turnout * 10) / 10,
          inecOfficePhone: '+2348000000099',
          boundary: square(lat, lng),
        },
      });

      let relocated = 0;
      for (let u = 0; u < 5; u++) {
        unitCounter++;
        const isStoryUnit = isStoryWard && u === 0;
        const moved = !isStoryUnit && rand() < 0.08;
        if (moved) relocated++;
        await prisma.pollingUnit.create({
          data: {
            inecPuCode: `${wardCode}-${String(u + 1).padStart(3, '0')}`,
            puDigits: `${wardCode}-${String(u + 1).padStart(3, '0')}`.replace(/\D/g, ''),
            wardId: ward.id,
            name: isStoryUnit ? 'Central School Ukpor I' : `${pick(['Community Primary School', 'Village Square', 'Town Hall', 'Health Centre', 'Market Square'])} ${lga.wards[w]} ${u + 1}`,
            address: `${lga.wards[w]}, ${lga.name} LGA, Anambra`,
            lat: lat + (rand() - 0.5) * 0.015,
            lng: lng + (rand() - 0.5) * 0.015,
            distanceToCollationKm: isStoryUnit ? 12 : Math.round(rand() * 25 * 10) / 10,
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
          relocatedUnitCount: relocated,
          pvcCoveragePct: pvcCoverage(registered, Math.round(registered * coverage)),
          readinessScore: readinessScore({ registeredVoters: registered, pvcCollectedEst: Math.round(registered * coverage), historicalTurnoutPct: turnout, unitCount: 5, relocatedUnitCount: relocated }),
        },
      });

      // a past report card so the trend chart has something to show
      const pastScore = 40 + rand() * 40;
      await prisma.wardReportCard.create({
        data: { wardId: ward.id, electionId: past.id, readinessScore: pastScore, avgOpeningMinutes: 60 + rand() * 90, turnoutPct: turnout, score: Math.round(pastScore * 10) / 10, band: pastScore >= 80 ? 'green' : pastScore >= 65 ? 'amber' : 'red', unitsTotal: 5, unitsOpened: 5 },
      });

      await prisma.volunteer.create({
        data: { phoneHash: hashPhone(`0907000${String(unitCounter).padStart(4, '0')}`), phoneEnc: encryptPhone(`0907000${String(unitCounter).padStart(4, '0')}`), name: `Coordinator ${lga.wards[w]}`, wardId: ward.id, assistTypes: ['physical', 'audio', 'nsl'], trained: true, isCoordinator: true },
      });
    }
  }

  const storyWard = await prisma.ward.findUniqueOrThrow({ where: { inecWardCode: '04-19-01' } });
  const storyUnit = await prisma.pollingUnit.findUniqueOrThrow({ where: { inecPuCode: '04-19-01-001' } });

  // --- demo cast ---
  const emeka = await prisma.buddy.create({
    data: { phoneHash: hashPhone('08031234567'), phoneEnc: encryptPhone('08031234567'), name: 'Emeka', wardId: storyWard.id, unitId: storyUnit.id, languagePref: 'pcm', literacyLevel: 'standard', pvcConfirmed: true, consentAt: new Date() },
  });
  const chioma = await prisma.rider.create({
    data: { buddyId: emeka.id, wardId: storyWard.id, unitId: storyUnit.id, name: 'Mama Chioma', pvcStatus: 'uncollected', assistNeeded: false, releaseCode: 'CHIOMA' },
  });
  const items = [
    { key: 'pvc_status', label: "Confirm the Rider's PVC status (collected or not)" },
    { key: 'polling_unit', label: "Confirm the Rider's polling unit (check if it moved)" },
    { key: 'collection_deadline', label: 'Note the PVC collection deadline and plan a trip if needed' },
  ];
  await prisma.checklistItem.createMany({ data: items.map((i) => ({ ...i, riderId: chioma.id, dueAt: election.pvcCollectionDeadline })) });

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

  const topics = ['pvc_collection', 'find_unit', 'what_to_bring', 'queue', 'rights'];
  for (const topic of topics) {
    for (const language of ['en', 'pcm', 'ha', 'yo', 'ig'] as const) {
      await prisma.mediaAsset.create({ data: { kind: 'audio', topic, language, title: `${topic.replace('_', ' ')} (${language})`, url: `https://media.example.org/audio/${language}/${topic}.mp3` } });
    }
    await prisma.mediaAsset.create({ data: { kind: 'nsl_video', topic, title: `${topic.replace('_', ' ')} (NSL)`, url: `https://media.example.org/nsl/${topic}.mp4` } });
  }

  const sponsor = await prisma.sponsor.create({ data: { name: 'Demo Foundation' } });
  await prisma.fundContribution.create({ data: { sponsorId: sponsor.id, amountNgn: 5_000_000, note: 'Last Mile Fund seed pledge' } });

  // campaign-start baselines for the Last Mile Fund (what activating an election does)
  await snapshotBaselines(election);

  console.log(`Seeded ${unitCounter} polling units in ${LGAS.length * 5} wards. Active election ${election.date.toISOString().slice(0, 10)}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
