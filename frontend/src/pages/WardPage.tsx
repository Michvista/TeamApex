import { Link, useParams } from 'react-router-dom'
import { API_URL, type Band, type Unit, type Ward } from '../lib/api'
import { useApi } from '../lib/hooks'
import { fmtTime, nf } from '../lib/format'
import { Fragment } from 'react'
import { IconArrowRight, IconArrowUpRight, IconPhone, StatusIcon } from '../components/icons'
import { BandChip, DemoNote, ErrorBox, Loading, Shell, Stat } from '../components/ui'

interface ReportCard {
  ward: Ward
  current: { score: number; band: Band; components?: { readiness: number; opening: number | null; turnout: number | null }; readinessScore: number; avgOpeningMinutes: number | null; unitsOpened: number; unitsTotal: number; escalations: number; lgaRank: number | null; lgaWardCount?: number } | null
  history: { electionName: string; score: number; band: Band }[]
  lgaRanking: { code: string; name: string; score: number; band: Band; rank: number | null }[]
  escalationLog: { unitCode: string; unitName: string; kind: 'no_start' | 'problem'; triggeredAt: string; acknowledged: boolean }[]
  source: string
}

export default function WardPage() {
  const { code = '' } = useParams()
  const card = useApi<ReportCard>(`/v1/reports/wards/${code}`, { pollMs: 60000 })
  const detail = useApi<Ward & { units: Unit[]; inecOfficePhone: string }>(`/v1/gapmap/wards/${code}`, { pollMs: 30000 })

  if (detail.loading && !detail.data) return <Shell back="/map"><Loading what="Loading ward" /></Shell>
  if (!detail.data) return <Shell back="/map"><ErrorBox error={detail.error} retry={() => detail.reload()} /></Shell>
  const w = detail.data
  const c = card.data?.current
  const opened = w.units.filter((u) => u.status === 'voting_started').length

  return (
    <Shell back="/map" title="Ward">
      <div className="eyebrow">{w.lga} · {w.state} · {w.code}</div>
      <div className="row-between"><h1 className="h2">{w.name}</h1><BandChip band={w.readinessBand} /></div>

      <div className="stats">
        <Stat label="Readiness" value={w.readinessScore} />
        <Stat label="PVC coverage" value={`${w.pvcCoveragePct}%`} hint={`${nf(w.registeredVoters)} registered`} />
        <Stat label="Units" value={w.unitCount} hint={w.relocatedUnitCount ? `${w.relocatedUnitCount} moved` : 'none moved'} />
      </div>

      {c ? (
        <section className="card report">
          <div className="row-between"><h3 className="h3">Ward service card</h3><BandChip band={c.band} label={`${c.score}`} /></div>
          <p className="muted small">How ready the ward is and how well its units opened. It scores the service voters got, not how anybody voted, and is never used to reward turnout.</p>
          <div className="stats">
            <Stat label="Readiness" value={c.components?.readiness ?? c.readinessScore} />
            <Stat label="Opening" value={c.components?.opening != null ? Math.round(c.components.opening) : '—'} hint={c.avgOpeningMinutes != null ? `avg ${c.avgOpeningMinutes} min late` : 'after election day'} />
            <Stat label="Units opened" value={`${c.unitsOpened}/${c.unitsTotal}`} hint="covered units" />
          </div>
          {c.lgaRank ? <p className="muted small">#{c.lgaRank}{c.lgaWardCount ? ` of ${c.lgaWardCount}` : ''} in {w.lga} on service quality.</p> : null}
          {(card.data?.history.length ?? 0) > 1 ? <p className="muted small trend">Trend: {card.data!.history.map((h, i) => <Fragment key={h.electionName}>{i ? <IconArrowRight size={14} /> : null}<span>{h.electionName} <strong>{Math.round(h.score)}</strong></span></Fragment>)}</p> : null}
          <a className="btn btn-ghost btn-sm" href={`${API_URL}/v1/reports/wards/${w.code}/card.svg`} target="_blank" rel="noreferrer"><IconArrowUpRight size={16} /> Share image</a>
        </section>
      ) : null}

      <section className="card">
        <div className="row-between"><h3 className="h3">Polling units today</h3><span className="muted small">{opened}/{w.units.length} voting</span></div>
        <ul className="list">
          {w.units.map((u) => (
            <li key={u.code}>
              <Link to={`/unit/${u.code}`}>{u.name} <span className="muted small">{u.code}</span></Link>
              <span className="row-gap">
                <span className={`status-glyph s-${u.status}`} title={u.status.replace('_', ' ')} role="img" aria-label={u.status.replace('_', ' ')}><StatusIcon status={u.status} size={16} /></span>
                {u.risk ? <BandChip band={u.risk.band} kind="risk" label={String(u.risk.score)} /> : null}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {card.data?.escalationLog.length ? (
        <section className="card">
          <h3 className="h3">Alerts sent to INEC and observers</h3>
          <ul className="list">
            {card.data.escalationLog.map((e) => <li key={`${e.unitCode}-${e.kind}-${e.triggeredAt}`}><span>{e.kind === 'no_start' ? 'Not started on time' : 'Problem reported'}: {e.unitName}</span><span className="muted small">{fmtTime(e.triggeredAt)}{e.acknowledged ? ' · acknowledged' : ''}</span></li>)}
          </ul>
        </section>
      ) : null}
      <a className="btn btn-ghost btn-sm" href={`tel:${w.inecOfficePhone}`}><IconPhone size={16} /> Call INEC ward office</a>
      <DemoNote>{card.data?.source ?? 'Ward figures are illustrative demo data.'}</DemoNote>
    </Shell>
  )
}
