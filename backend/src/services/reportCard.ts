/**
 * Ward Report Card (Build Doc §11). Operational data only: never names
 * officials, never touches results integrity, never individual voter data.
 */
import type { Election } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { minutesBetween } from '../lib/time.js';
import { pollOpenAt } from './elections.js';
import { readinessBand, reportCardScore } from './scoring.js';

export async function computeWardCard(wardId: string, election: Election) {
  const ward = await prisma.ward.findUniqueOrThrow({ where: { id: wardId } });
  const units = await prisma.pollingUnit.findMany({ where: { wardId }, select: { votingStartedAt: true } });
  const open = pollOpenAt(election);
  const opened = units.filter((u) => u.votingStartedAt);
  const avgOpening = opened.length
    ? Math.round((opened.reduce((s, u) => s + Math.max(0, minutesBetween(open, u.votingStartedAt!)), 0) / opened.length) * 10) / 10
    : null;
  const result = await prisma.wardResult.findUnique({ where: { wardId_electionId: { wardId, electionId: election.id } } });
  const turnout = result && result.registered > 0 ? Math.round((result.votesCast / result.registered) * 1000) / 10 : null;
  const escalations = await prisma.escalationLog.count({ where: { electionId: election.id, unit: { wardId } } });
  const s = reportCardScore({ readiness: ward.readinessScore, avgOpeningMinutes: avgOpening, turnoutPct: turnout });

  const existing = await prisma.wardReportCard.findUnique({ where: { wardId_electionId: { wardId, electionId: election.id } } });
  const data = {
    readinessScore: ward.readinessScore,
    avgOpeningMinutes: avgOpening,
    unitsOpened: opened.length,
    unitsTotal: units.length,
    escalations,
    turnoutPct: turnout,
    score: s.score,
    band: s.band,
    lastComputedAt: new Date(),
  };
  return prisma.wardReportCard.upsert({
    where: { wardId_electionId: { wardId, electionId: election.id } },
    create: { wardId, electionId: election.id, baselineBand: readinessBand(ward.readinessScore), ...data },
    update: { ...data, baselineBand: existing?.baselineBand ?? readinessBand(ward.readinessScore) },
  });
}

/** Recompute every ward, then rank within each LGA. */
export async function computeAllCards(election: Election) {
  const wards = await prisma.ward.findMany({ select: { id: true } });
  for (const w of wards) await computeWardCard(w.id, election);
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
