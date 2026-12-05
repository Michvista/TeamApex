/**
 * Prepare a load-test database: the real Nnewi seed with election day = today,
 * one verified reporter per polling unit, and BUDDIES Buddies spread over the
 * units (so status taps fan out to real nudge volumes).
 *
 *   DATABASE_URL=postgresql://.../wakago_load BUDDIES=6000 npx tsx loadtest/setup.ts
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { signToken } from '../src/lib/auth.js';
import { encryptPhone, hashPhone, hashPin } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';

const BUDDIES = Number(process.env.BUDDIES ?? 6000);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

async function main() {
  execSync('npx prisma migrate deploy', { stdio: 'ignore' });
  execSync('npx tsx prisma/seed.ts', { stdio: 'inherit', env: { ...process.env, DEMO_ELECTION_DATE: today } });
  const units = await prisma.pollingUnit.findMany({ select: { id: true, inecPuCode: true, puDigits: true, wardId: true } });

  const pin = hashPin('123456');
  const reporters = units.map((u, i) => {
    const phone = `0810${String(i).padStart(7, '0')}`;
    return { phoneHash: hashPhone(phone), phoneEnc: encryptPhone(phone), role: 'observer' as const, unitId: u.id, verified: true, pinHash: pin };
  });
  await prisma.fieldReporter.deleteMany({ where: { phoneHash: { in: reporters.map((r) => r.phoneHash) } } });
  await prisma.fieldReporter.createMany({ data: reporters });
  const saved = await prisma.fieldReporter.findMany({ where: { phoneHash: { in: reporters.map((r) => r.phoneHash) } } });

  const langs = ['en', 'pcm', 'ha', 'yo', 'ig'] as const;
  const buddies = Array.from({ length: BUDDIES }, (_, i) => {
    const u = units[i % units.length]!;
    const phone = `0911${String(i).padStart(7, '0')}`;
    return { phoneHash: hashPhone(phone), phoneEnc: encryptPhone(phone), name: `Load ${i}`, wardId: u.wardId, unitId: u.id, languagePref: langs[i % 5], consentAt: new Date(), lastInboundAt: i % 2 ? new Date() : null };
  });
  for (let i = 0; i < buddies.length; i += 2000) await prisma.buddy.createMany({ data: buddies.slice(i, i + 2000), skipDuplicates: true });
  // status updates go to Buddies whose Rider votes at the unit, so each Buddy gets one Rider
  const saved_b = await prisma.buddy.findMany({ where: { name: { startsWith: 'Load ' } }, select: { id: true, wardId: true, unitId: true } });
  for (let i = 0; i < saved_b.length; i += 2000) {
    await prisma.rider.createMany({ data: saved_b.slice(i, i + 2000).map((b) => ({ buddyId: b.id, wardId: b.wardId, unitId: b.unitId, name: 'Rider', pvcStatus: 'confirmed' as const })) });
  }

  writeFileSync(
    'loadtest/fixtures.json',
    JSON.stringify({
      electionDay: today,
      units: units.map((u) => ({ code: u.inecPuCode, digits: u.puDigits })),
      reporterTokens: saved.map((r) => signToken({ kind: 'reporter', id: r.id, unitId: r.unitId, phoneHash: r.phoneHash }, '6h')),
      reporterPhones: reporters.map((_, i) => `+234810${String(i).padStart(7, '0')}`),
    }),
  );
  console.log(`Load DB ready: ${units.length} units, ${saved.length} reporters, ${BUDDIES} Buddies, election day ${today}.`);
}

main()
  .then(() => prisma.$disconnect())
  .finally(() => process.exit()); // auth/crypto imports open Redis
