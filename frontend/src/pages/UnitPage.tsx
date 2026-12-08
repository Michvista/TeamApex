import { Link, useParams } from 'react-router-dom'
import type { Unit, UnitStatusView, Ward } from '../lib/api'
import { useApi } from '../lib/hooks'
import { BandChip, DemoNote, ErrorBox, Loading, Shell, StatusCard } from '../components/ui'
import { IconAlert, IconMessage } from '../components/icons'

export default function UnitPage() {
  const { code = '' } = useParams()
  const unit = useApi<Unit & { ward: Ward; live: UnitStatusView }>(`/v1/units/${code}`)
  const live = useApi<UnitStatusView>(`/v1/units/${code}/status`, { pollMs: 30000 })

  if (unit.loading && !unit.data) return <Shell back="/map"><Loading what="Loading polling unit" /></Shell>
  if (!unit.data) return <Shell back="/map"><ErrorBox error={unit.error} retry={() => unit.reload()} /></Shell>
  const u = unit.data
  const s = live.data ?? u.live

  return (
    <Shell back={`/ward/${u.ward.code}`} title="Polling unit">
      <div className="eyebrow"><Link to={`/ward/${u.ward.code}`}>{u.ward.name}</Link> · {u.ward.lga} · {u.code}</div>
      <h1 className="h2">{u.name}</h1>
      {u.relocated ? <p className="warn-box"><IconAlert size={18} /><span>This unit has moved: {u.relocationNotice}</span></p> : null}

      <StatusCard s={s} big />
      <p className="muted small">Updated by accredited reporters at this unit. Refreshes every 30 seconds.</p>

      {u.risk ? (
        <section className="card">
          <div className="row-between"><h3 className="h3">Election-day risk forecast</h3><BandChip band={u.risk.band} kind="risk" label={`${u.risk.score}/100`} /></div>
          {u.risk.topReasons.length ? <ul className="reasons">{u.risk.topReasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="muted">No strong risk factors.</p>}
          <p className="muted small">A planning forecast from this unit's history. It flags where to send help early. It is not a prediction about any person or result.</p>
        </section>
      ) : null}

      <section className="card">
        <h3 className="h3 h3-ico"><IconMessage size={20} /> Get this on WhatsApp</h3>
        <p>Send <code>STATUS {u.code}</code> to the Waka Go number for the latest update, any time.</p>
      </section>
      <DemoNote>Unit name and code are real INEC data. Risk history is illustrative demo data.</DemoNote>
    </Shell>
  )
}
