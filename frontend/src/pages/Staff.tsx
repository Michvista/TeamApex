import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError, tokens, type Escalation } from '../lib/api'
import { useApi } from '../lib/hooks'
import { ago, fmtDate, fmtTime } from '../lib/format'
import { DEMO, PhoneLogin } from '../components/PhoneLogin'
import { ErrorBox, Loading, Shell, LogoutButton } from '../components/ui'
import { IconAlert, IconCheck, IconClock, IconRefresh } from '../components/icons'

interface Metric { value: number; target?: number; unit?: string }
interface Dashboard {
  election: { id: string; name: string; date: string } | null
  metrics: Record<string, Metric>
  totals: { buddies: number; riders: number; unitsTotal: number; unitsCovered: number; wards: number }
  escalationsUndelivered: number
  llm?: Record<string, unknown>
}

const METRIC_LABEL: Record<string, string> = {
  buddyRiderPairs: 'Buddy and Rider pairs',
  pvcConfirmationRate: 'Riders with PVC confirmed',
  unitsWithTrackerTap: 'Covered units reporting',
  nudgeDeliveryRate: 'Messages delivered',
  assistConfirmed: 'Assists matched (PWD, elderly)',
  escalationsSent: 'Late-opening alerts sent',
  wardsWithReportCard: 'Wards with a service card',
}

export default function Staff() {
  const [authed, setAuthed] = useState(!!tokens.get('staff'))
  if (!authed) {
    return (
      <Shell title="Situation room">
        <h1 className="h1">Situation room</h1>
        <p className="lede">For INEC desks, CSO situation rooms and ward coordinators.</p>
        <PhoneLogin as="staff" onDone={() => setAuthed(true)} demo={DEMO ? [{ phone: '08000000002', who: 'Demo CSO desk' }, { phone: '08000000001', who: 'Demo admin' }] : undefined} />
      </Shell>
    )
  }
  return <Room onLogout={() => { tokens.clear('staff'); setAuthed(false) }} />
}

function Room({ onLogout }: { onLogout: () => void }) {
  const dash = useApi<Dashboard>('/v1/admin/dashboard', { auth: 'staff', pollMs: 20000 })
  const esc = useApi<Escalation[]>('/v1/admin/escalations', { auth: 'staff', pollMs: 10000 })
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  if (dash.error?.status === 401) { onLogout(); return null }

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setErr(null)
    try { await fn(); void esc.reload(true); void dash.reload(true) } catch (e) { setErr((e as ApiError).message) } finally { setBusy(null) }
  }

  const open = esc.data?.filter((e) => !e.acknowledged) ?? []
  const done = esc.data?.filter((e) => e.acknowledged) ?? []

  return (
    <Shell title="Situation room" actions={<LogoutButton onClick={onLogout} />}>
      <div className="row-between">
        <div>
          <h1 className="h2">Situation room</h1>
          {dash.data?.election ? <p className="muted">{dash.data.election.name} · {fmtDate(dash.data.election.date)}</p> : null}
        </div>
        <button className="btn btn-ghost btn-sm" disabled={busy === 'check'} onClick={() => void run('check', () => api('/v1/admin/jobs/escalation-check?sync=true', { auth: 'staff', body: {} }))}>
          <IconRefresh size={16} /> {busy === 'check' ? 'Checking…' : 'Run late-opening check'}
        </button>
      </div>
      {err ? <ErrorBox error={new Error(err)} /> : null}
      {dash.data && dash.data.escalationsUndelivered > 0 ? (
        <div className="alert-red" role="alert"><IconAlert size={20} /><span><strong>{dash.data.escalationsUndelivered} alert{dash.data.escalationsUndelivered > 1 ? 's' : ''} not delivered yet.</strong> The system keeps retrying. Call the ward desk directly.</span></div>
      ) : null}

      <section className="card">
        <div className="row-between"><h3 className="h3">Needs attention</h3><span className="pill">{open.length}</span></div>
        {esc.loading && !esc.data ? <Loading what="Loading alerts" /> : esc.error && !esc.data ? <ErrorBox error={esc.error} retry={() => esc.reload()} /> : open.length ? (
          <ul className="esc-list">
            {open.map((e) => (
              <li key={e.id} className={`esc esc-${e.kind}`}>
                <div className="esc-head">
                  <span className="esc-kind">{e.kind === 'no_start' ? <><IconClock size={15} /> Not started on time</> : <><IconAlert size={15} /> Problem reported</>}</span>
                  <span className="muted small">{fmtTime(e.triggeredAt)} · {ago(e.triggeredAt)}</span>
                </div>
                <Link to={`/unit/${e.unit.inecPuCode}`} className="esc-unit">{e.unit.name}</Link>
                <div className="muted small">{e.unit.ward.name} · {e.unit.ward.lga} · {e.unit.inecPuCode}</div>
                <div className="muted small">
                  {e.notifiedAt ? `Sent to INEC desk and observers ${fmtTime(e.notifiedAt)}` : `Not delivered yet (attempt ${e.attempts})${e.lastError ? `: ${e.lastError}` : ''}`}
                </div>
                <div className="row-gap">
                  <button className="btn btn-primary btn-sm" disabled={busy === e.id} onClick={() => void run(e.id, () => api(`/v1/admin/escalations/${e.id}/ack`, { auth: 'staff', body: {} }))}>
                    <IconCheck size={16} /> {busy === e.id ? 'Saving…' : 'Acknowledge'}
                  </button>
                  <span className="muted small">A person decides what happens next. The system only flags.</span>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No open alerts. Units that haven't started voting by the threshold time will appear here.</p>}
      </section>

      {dash.loading && !dash.data ? <Loading what="Loading metrics" /> : dash.data ? (
        <section className="card">
          <h3 className="h3">Pilot metrics</h3>
          <div className="metrics">
            {Object.entries(dash.data.metrics).map(([k, m]) => {
              const pct = m.target ? Math.min(100, (m.value / m.target) * 100) : null
              return (
                <div key={k} className="metric">
                  <div className="row-between"><span>{METRIC_LABEL[k] ?? k}</span><strong>{m.value}{m.unit ?? ''}{m.target != null ? <span className="muted"> / {m.target}{m.unit ?? ''}</span> : null}</strong></div>
                  {pct != null ? <div className="progress"><i style={{ width: `${pct}%` }} className={pct >= 100 ? 'ok' : ''} /></div> : null}
                </div>
              )
            })}
          </div>
          <p className="muted small">{dash.data.totals.buddies} Buddies · {dash.data.totals.unitsCovered} of {dash.data.totals.unitsTotal} units covered by a verified reporter · {dash.data.totals.wards} wards</p>
        </section>
      ) : null}

      {done.length ? (
        <details className="card">
          <summary className="h3">Acknowledged ({done.length})</summary>
          <ul className="list">
            {done.map((e) => <li key={e.id}><span>{e.unit.name}</span><span className="muted small">{fmtTime(e.acknowledgedAt)}</span></li>)}
          </ul>
        </details>
      ) : null}
    </Shell>
  )
}
