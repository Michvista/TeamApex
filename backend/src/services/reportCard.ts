/**
 * Ward Report Card (Build Doc §11). Operational data only: never names
 * officials, never touches results integrity, never individual voter data.
 */
import type { Election } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { minutesBetween } from '../lib/time.js';
import { escalationThresholdAt, pollOpenAt } from './elections.js';
import { OPENING_ZERO_AT_MINUTES, reportCardScore } from './scoring.js';

/**
 * Opening component: average minutes from poll-open to the first "voting
 * started" tap, over COVERED units (a verified reporter, or any tap this
 * election). Once the escalation threshold has passed, a covered unit that
 * never opened counts as OPENING_ZERO_AT_MINUTES, so a ward cannot score well
 * because most of its units never opened.
 */
export function averageOpeningMinutes(openedMinutes: number[], unopened: number, thresholdPassed: boolean): number | null {
  const values = [...openedMinutes.map((m) => Math.max(0, m)), ...(thresholdPassed ? Array(unopened).fill(OPENING_ZERO_AT_MINUTES) : [])];
  if (!values.length) return null;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
}

export async function computeWardCard(wardId: string, election: Election, now = new Date()) {
  const ward = await prisma.ward.findUniqueOrThrow({ where: { id: wardId } });
  const units = await prisma.pollingUnit.findMany({
    where: { wardId, OR: [{ reporters: { some: { verified: true } } }, { states: { some: { electionId: election.id } } }] },
    select: { states: { where: { electionId: election.id }, select: { votingStartedAt: true } } },
  });
  const open = pollOpenAt(election);
  const opened = units.map((u) => u.states[0]?.votingStartedAt).filter((d): d is Date => !!d);
  const avgOpening = averageOpeningMinutes(
    opened.map((d) => minutesBetween(open, d)),
    units.length - opened.length,
    now >= escalationThresholdAt(election, ward.state),
  );
  const result = await prisma.wardResult.findUnique({ where: { wardId_electionId: { wardId, electionId: election.id } } });
  const turnout = result && result.registered > 0 ? Math.round((result.votesCast / result.registered) * 1000) / 10 : null;
  const escalations = await prisma.escalationLog.count({ where: { electionId: election.id, kind: 'no_start', unit: { wardId } } });
  const s = reportCardScore({ readiness: ward.readinessScore, avgOpeningMinutes: avgOpening, turnoutPct: turnout });

  const data = {
    readinessScore: ward.readinessScore,
    avgOpeningMinutes: avgOpening,
    unitsOpened: opened.length,
    unitsTotal: units.length,
    escalations,
    turnoutPct: turnout,
    score: s.score,
    band: s.band,
    lastComputedAt: now,
  };
  // the baseline is only ever written by snapshotBaselines (election activation)
  return prisma.wardReportCard.upsert({
    where: { wardId_electionId: { wardId, electionId: election.id } },
    create: { wardId, electionId: election.id, ...data },
    update: data,
  });
}

/**
 * Called when an election is activated: records each ward's starting card
 * (readiness only) as the baseline the Last Mile Fund's red -> green test uses.
 * Never overwrites an existing baseline.
 */
export async function snapshotBaselines(election: Election, now = new Date()) {
  const wards = await prisma.ward.findMany({ select: { id: true, readinessScore: true } });
  for (const w of wards) {
    const s = reportCardScore({ readiness: w.readinessScore, avgOpeningMinutes: null, turnoutPct: null });
    const key = { wardId_electionId: { wardId: w.id, electionId: election.id } };
    const existing = await prisma.wardReportCard.findUnique({ where: key });
    if (existing?.baselineBand) continue;
    const baseline = { baselineBand: s.band, baselineScore: s.score, baselineAt: now };
    if (existing) await prisma.wardReportCard.update({ where: key, data: baseline });
    else
      await prisma.wardReportCard.create({
        data: { wardId: w.id, electionId: election.id, readinessScore: w.readinessScore, score: s.score, band: s.band, lastComputedAt: now, ...baseline },
      });
  }
  return wards.length;
}

/** Recompute every ward, then rank within each LGA. */
export async function computeAllCards(election: Election, now = new Date()) {
  const wards = await prisma.ward.findMany({ select: { id: true } });
  for (const w of wards) await computeWardCard(w.id, election, now);
  const cards = await prisma.wardReportCard.findMany({ where: { electionId: election.id }, include: { ward: true } });
  const byLga = new Map<string, typeof cards>();
  for (const c of cards) {
    const k = `${c.ward.state}|${c.ward.lga}`;
    byLga.set(k, [...(byLga.get(k) ?? []), c]);
  }
  for (const group of byLga.values()) {
    group.sort((a, b) => b.score - a.score);
    for (let i = 0; i < group.length; i++) {
      await prisma.wardReportCard.update({ where: { id: group[i]!.id }, data: { lgaRank: i + 1 } });
    }
  }
  return cards.length;
}

/** Shareable SVG card image for a ward (social preview / download). */
export function renderCardSvg(c: {
  wardName: string;
  lga: string;
  state: string;
  score: number;
  band: string;
  readiness: number;
  opening: number | null;
  turnout: number | null;
  electionName: string;
}): string {
  const color = c.band === 'green' ? '#1a7f37' : c.band === 'amber' ? '#b7791f' : '#c53030';
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const row = (y: number, label: string, value: string) =>
    `<text x="60" y="${y}" font-size="30" fill="#333">${label}</text><text x="1140" y="${y}" font-size="30" fill="#111" text-anchor="end" font-weight="700">${value}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Helvetica, Arial, sans-serif">
<rect width="1200" height="630" fill="#fafaf7"/>
<rect width="1200" height="14" fill="${color}"/>
<text x="60" y="90" font-size="28" fill="#555">Waka Go Ward Report Card · ${esc(c.electionName)}</text>
<text x="60" y="160" font-size="56" font-weight="700" fill="#111">${esc(c.wardName)}</text>
<text x="60" y="205" font-size="30" fill="#555">${esc(c.lga)}, ${esc(c.state)}</text>
<circle cx="1030" cy="150" r="95" fill="${color}"/>
<text x="1030" y="170" font-size="64" font-weight="700" fill="#fff" text-anchor="middle">${Math.round(c.score)}</text>
${row(320, 'Readiness (PVC + confirmed unit)', `${Math.round(c.readiness)}%`)}
${row(390, 'Average opening delay', c.opening == null ? 'pending' : `${Math.round(c.opening)} min`)}
${row(460, 'Turnout', c.turnout == null ? 'pending' : `${Math.round(c.turnout)}%`)}
<text x="60" y="580" font-size="22" fill="#777">Sourced from crowdsourced tracker reports and INEC public data. Operational performance only.</text>
</svg>`;
}
