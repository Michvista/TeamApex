import { useCallback, useEffect, useState } from 'react'
import { ApiError, tokens, type UnitStatus, type UnitStatusView } from '../lib/api'
import { useApi, useOnline } from '../lib/hooks'
import { enqueue, flush, pending, type QueuedTap, type SyncResult } from '../lib/queue'
import { fmtTime } from '../lib/format'
import { DEMO, PhoneLogin } from '../components/PhoneLogin'
import { ErrorBox, Loading, Shell, StatusCard, LogoutButton } from '../components/ui'
import { IconCheck, IconAlert, IconClock, IconSend, IconWifi, IconWifiOff, StatusIcon } from '../components/icons'

type Tap = Exclude<UnitStatus, 'unknown'>
interface TrackerMe {
  reporter: { id: string; name: string; role: string; verified: boolean }
  unit: { code: string; name: string; ward: string; lga: string }
  live: UnitStatusView
  recent: { id: string; status: Tap; timestamp: string; syncedLate: boolean; mine: boolean }[]
  options: Tap[]
}

const BUTTONS: { status: Tap; pcm: string; en: string }[] = [
  { status: 'materials_arrived', pcm: 'Materials don land', en: 'Materials arrived' },
  { status: 'bvas_ok', pcm: 'BVAS dey work', en: 'BVAS working' },
  { status: 'voting_started', pcm: 'Voting don start', en: 'Voting started' },
  { status: 'problem', pcm: 'Problem dey', en: 'Problem' },
]
const LABEL = Object.fromEntries(BUTTONS.map((b) => [b.status, b.pcm])) as Record<Tap, string>

export default function Reporter() {
  const [authed, setAuthed] = useState(!!tokens.get('reporter'))
  if (!authed) {
    return (
      <Shell title="Field reporter">
        <h1 className="h1">Election-day tracker</h1>
        <p className="lede">For accredited observers and CSO volunteers. Four buttons, works offline.</p>
        <PhoneLogin as="reporter" onDone={() => setAuthed(true)} demo={DEMO ? [{ phone: '08051234567', who: 'Demo reporter (Ukpor I)' }] : undefined} />
      </Shell>
    )
  }
  return <Tracker onLogout={() => { tokens.clear('reporter'); setAuthed(false) }} />
}

function Tracker({ onLogout }: { onLogout: () => void }) {
  const online = useOnline()
  const me = useApi<TrackerMe>('/v1/tracker/me', { auth: 'reporter', pollMs: 30000 })
  const [queue, setQueue] = useState<QueuedTap[]>([])
  const [flash, setFlash] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null)
  const [confirmProblem, setConfirmProblem] = useState(false)

  const refreshQueue = useCallback(async () => setQueue(await pending()), [])

  const sync = useCallback(async () => {
    let r: { sent: SyncResult[]; dropped: SyncResult[] }
    try { r = await flush() } catch (e) { if ((e as ApiError).status === 401) onLogout(); return }
    await refreshQueue()
    if (r.sent.length) { void me.reload(true); if (r.sent.some((s) => s.syncedLate)) setFlash({ tone: 'ok', text: `${r.sent.length} saved update${r.sent.length > 1 ? 's' : ''} sent. Marked as sent late, with the time you tapped.` }) }
    if (r.dropped.length) setFlash({ tone: 'bad', text: `Not accepted: ${r.dropped[0].error}` })
  }, [me, onLogout, refreshQueue])

  useEffect(() => { void refreshQueue(); void sync() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (online) void sync() }, [online]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => { void sync() }, 15000); return () => clearInterval(t) }, [sync])

  async function tap(status: Tap) {
    if (status === 'problem' && !confirmProblem) { setConfirmProblem(true); return }
    setConfirmProblem(false)
    navigator.vibrate?.(40)
    await enqueue(status)
    await refreshQueue()
    if (!navigator.onLine) { setFlash({ tone: 'warn', text: `Saved on this phone: "${LABEL[status]}" at ${fmtTime(new Date().toISOString())}. It will send when you get network.` }); return }
    setFlash({ tone: 'ok', text: `Sending "${LABEL[status]}"…` })
    await sync()
    if ((await pending()).length === 0) setFlash({ tone: 'ok', text: `Sent: "${LABEL[status]}" at ${fmtTime(new Date().toISOString())}` })
    else setFlash({ tone: 'warn', text: 'Saved on this phone. Network is weak, we will keep trying.' })
  }

  if (me.loading && !me.data) return <Shell title="Field reporter"><Loading what="Loading your polling unit" /></Shell>
  if (me.error && !me.data) return <Shell title="Field reporter"><ErrorBox error={me.error} retry={() => me.reload()} /></Shell>
  const d = me.data!

  return (
    <Shell title="Field reporter" actions={<LogoutButton onClick={onLogout} />}>
      <div className={`net ${online ? 'net-on' : 'net-off'}`} role="status">
        {online ? <IconWifi size={18} /> : <IconWifiOff size={18} />}
        {online ? 'Online' : 'Offline: taps are saved on this phone'}
        {queue.length ? <strong> · {queue.length} waiting to send</strong> : null}
      </div>

      <section className="unit-head">
        <div className="eyebrow">{d.unit.ward} · {d.unit.lga} · {d.unit.code}</div>
        <h1 className="h2">{d.unit.name}</h1>
        <p className="muted small">Hi {d.reporter.name}. Tap what you can see right now. One tap per change.</p>
      </section>

      <StatusCard s={d.live} />

      <div className="tap-grid">
        {BUTTONS.map((b) => (
          <button key={b.status} className={`tap tap-${b.status} ${confirmProblem && b.status === 'problem' ? 'tap-confirm' : ''}`} onClick={() => void tap(b.status)} disabled={!d.reporter.verified}>
            <span className="tap-icon"><StatusIcon status={b.status} size={30} /></span>
            <span className="tap-pcm">{confirmProblem && b.status === 'problem' ? 'Tap again to report' : b.pcm}</span>
            <span className="tap-en">{b.en}</span>
          </button>
        ))}
      </div>
      {confirmProblem ? <p className="muted small center">A problem report goes straight to the situation room. <button className="btn btn-link btn-sm" onClick={() => setConfirmProblem(false)}>Cancel</button></p> : null}
      {!d.reporter.verified ? <p className="field-error">Your account is waiting for verification by a coordinator.</p> : null}

      {flash ? <div className={`flash flash-${flash.tone}`} role="status">{flash.tone === 'ok' ? <IconCheck size={20} /> : flash.tone === 'warn' ? <IconClock size={20} /> : <IconAlert size={20} />}<span>{flash.text}</span></div> : null}

      {queue.length ? (
        <section className="card">
          <h3 className="h3">Waiting to send</h3>
          <ul className="list">
            {queue.map((q) => (
              <li key={q.clientId}><span>{LABEL[q.status]}</span><span className="muted">tapped {fmtTime(q.clientTimestamp)}</span></li>
            ))}
          </ul>
          <button className="btn btn-ghost btn-sm" onClick={() => void sync()} disabled={!online}><IconSend size={16} /> Send now</button>
        </section>
      ) : null}

      <section className="card">
        <h3 className="h3">Today at this unit</h3>
        {d.recent.length ? (
          <ul className="list">
            {d.recent.map((r) => (
              <li key={r.id}>
                <span>{LABEL[r.status]} {r.mine ? <em className="muted">(you)</em> : null}</span>
                <span className="muted">{fmtTime(r.timestamp)}{r.syncedLate ? ' · sent late' : ''}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No updates yet.</p>}
      </section>
      <p className="muted small center">No free text, no photos, no GPS. We only record which button and when.</p>
    </Shell>
  )
}
