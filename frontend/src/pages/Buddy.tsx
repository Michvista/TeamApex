import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError, tokens, type Briefing, type Buddy as BuddyT, type Nudge, type Rider, type Unit, type Ward } from '../lib/api'
import { useApi } from '../lib/hooks'
import { ago, fmtDate, fmtTime, LANGS } from '../lib/format'
import { DEMO, PhoneLogin } from '../components/PhoneLogin'
import { MessageText } from '../components/MessageText'
import { BandChip, ErrorBox, Loading, Shell, StatusCard, LogoutButton } from '../components/ui'
import { IconAlert, IconArrowUpRight, IconCard, IconCheck, IconClock, IconMessage, IconPhone, IconShield, IconSpeaker } from '../components/icons'

export default function Buddy() {
  const [, force] = useState(0)
  const rerender = () => force((n) => n + 1)
  if (tokens.get('buddy')) return <BuddyHome onLogout={() => { tokens.clear('buddy'); rerender() }} />
  if (tokens.get('phone')) return <Signup onDone={rerender} onCancel={() => { tokens.clear('phone'); rerender() }} />
  return (
    <Shell title="Buddy">
      <h1 className="h1">Carry one person go vote.</h1>
      <p className="lede">You help one neighbour, auntie or grandpa get their PVC, find their polling unit, and stay in the queue on election day.</p>
      <PhoneLogin as="buddy" onDone={(r) => { if (!r.registered) sessionStorage.setItem('wakago.phone', r.phone); rerender() }}
        demo={DEMO ? [{ phone: '08031234567', who: 'Emeka (demo Buddy)' }, { phone: '08061112222', who: 'New Buddy sign-up' }] : undefined} />
    </Shell>
  )
}

// ---------------- sign-up ----------------
function Signup({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const phone = sessionStorage.getItem('wakago.phone') ?? ''
  const wards = useApi<Ward[]>('/v1/gapmap/wards')
  const [f, setF] = useState({ name: '', wardCode: '', unitCode: '', languagePref: 'pcm', literacyLevel: 'standard', availability: 'anytime', pvcConfirmed: true, consent: false })
  const units = useApi<Unit[]>(f.wardCode ? `/v1/units?wardCode=${f.wardCode}` : null)
  const [errs, setErrs] = useState<Record<string, string[]>>({})
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setErr(null); setErrs({})
    try {
      const r = await api<{ token: string; buddy: BuddyT }>('/v1/buddies', { auth: 'phone', body: { ...f, phone } })
      tokens.clear('phone'); tokens.set('buddy', r.token); sessionStorage.removeItem('wakago.phone')
      onDone()
    } catch (e) {
      const a = e as ApiError
      if (a.status === 401) { setErr('Your sign-up session expired (30 minutes). Log in again.'); return }
      setErrs(a.fieldErrors); setErr(a.message)
    } finally { setBusy(false) }
  }
  const fe = (k: string) => (errs[k]?.[0] ? <span className="field-error">{errs[k][0]}</span> : null)

  return (
    <Shell title="Become a Buddy">
      <h1 className="h2">Become a Buddy</h1>
      <form className="card stack" onSubmit={submit}>
        <label className="field"><span>Your first name</span><input value={f.name} onChange={(e) => set('name', e.target.value)} required maxLength={40} />{fe('name')}</label>
        <label className="field"><span>Your ward</span>
          {wards.loading ? <Loading what="Loading wards" /> : (
            <select value={f.wardCode} onChange={(e) => setF((x) => ({ ...x, wardCode: e.target.value, unitCode: '' }))} required>
              <option value="">Choose ward</option>
              {wards.data?.slice().sort((a, b) => a.lga.localeCompare(b.lga) || a.name.localeCompare(b.name)).map((w) => <option key={w.code} value={w.code}>{w.name} ({w.lga})</option>)}
            </select>
          )}{fe('wardCode')}
        </label>
        <label className="field"><span>Your polling unit</span>
          <select value={f.unitCode} onChange={(e) => set('unitCode', e.target.value)} required disabled={!f.wardCode}>
            <option value="">{f.wardCode ? (units.loading ? 'Loading…' : 'Choose polling unit') : 'Pick a ward first'}</option>
            {units.data?.map((u) => <option key={u.code} value={u.code}>{u.name} · {u.code}</option>)}
          </select>{fe('unitCode')}
        </label>
        <div className="field"><span>Messages in</span>
          <div className="seg">{LANGS.map((l) => <button type="button" key={l.code} className={f.languagePref === l.code ? 'on' : ''} onClick={() => set('languagePref', l.code)}>{l.label}</button>)}</div>
          {['ha', 'yo', 'ig'].includes(f.languagePref) ? <span className="muted small">Hausa, Yorùbá and Igbo messages are drafts awaiting native-speaker review. Key alerts also come in Pidgin.</span> : null}
        </div>
        <label className="check"><input type="checkbox" checked={f.literacyLevel === 'simplified'} onChange={(e) => set('literacyLevel', e.target.checked ? 'simplified' : 'standard')} /> Send me short, simple messages and voice notes</label>
        <label className="check"><input type="checkbox" checked={f.pvcConfirmed} onChange={(e) => set('pvcConfirmed', e.target.checked)} /> I have my own PVC</label>

        <div className="notice">
          <h3 className="h3"><IconShield size={20} /> How we use your data</h3>
          <ul>
            <li>We keep your phone number encrypted, your name, ward and polling unit. Nothing about who you vote for.</li>
            <li>We use it only to send you Waka Go reminders and election-day updates for your unit.</li>
            <li>We never share it with any party or candidate. Data is deleted 90 days after the election.</li>
            <li>You can delete your account any time from your profile.</li>
          </ul>
          <p className="muted small">Under the Nigeria Data Protection Act 2023.</p>
        </div>
        <label className="check"><input type="checkbox" checked={f.consent} onChange={(e) => set('consent', e.target.checked)} /> I agree</label>{fe('consent')}
        {err ? <p className="field-error" role="alert">{err}</p> : null}
        <button className="btn btn-primary btn-block" disabled={busy || !f.consent}>{busy ? 'Saving…' : 'Join as Buddy'}</button>
        <button type="button" className="btn btn-link" onClick={onCancel}>Cancel</button>
      </form>
    </Shell>
  )
}

// ---------------- home ----------------
function BuddyHome({ onLogout }: { onLogout: () => void }) {
  const me = useApi<BuddyT>('/v1/buddies/me', { auth: 'buddy' })
  const riders = useApi<Rider[]>('/v1/buddies/me/riders', { auth: 'buddy' })
  const briefing = useApi<Briefing>('/v1/buddies/me/briefing', { auth: 'buddy', pollMs: 30000 })
  const nudges = useApi<Nudge[]>('/v1/buddies/me/nudges', { auth: 'buddy', pollMs: 15000 })

  if (me.error?.status === 401) { onLogout(); return null }
  if (me.loading && !me.data) return <Shell title="Buddy"><Loading what="Loading" /></Shell>
  if (!me.data) return <Shell title="Buddy"><ErrorBox error={me.error} retry={() => me.reload()} /></Shell>

  const reloadAll = () => { void riders.reload(true); void briefing.reload(true); void nudges.reload(true) }
  const b = me.data
  const isToday = briefing.data && new Date(briefing.data.election.date).toDateString() === new Date().toDateString()

  return (
    <Shell title="Buddy" actions={<LogoutButton onClick={onLogout} />}>
      <h1 className="h2">Hi {b.name}</h1>
      {briefing.data ? <p className="muted">{briefing.data.election.name} · {fmtDate(briefing.data.election.date)}{isToday ? <strong> · TODAY</strong> : null}</p> : null}

      {briefing.data?.riders.map((r) => (
        <section key={r.riderId} className="card briefing">
          <div className="eyebrow">Election day · {r.riderName}</div>
          <h2 className="h3"><Link to={`/unit/${r.unit.code}`}>{r.unit.name}</Link></h2>
          <StatusCard s={r.status} big />
          <div className="brief-row">
            <div><span className="muted small"><IconClock size={14} /> Go by</span><strong className="big-time">{fmtTime(r.recommendedArrival)}</strong></div>
            <div><span className="muted small"><IconCard size={14} /> Bring</span><strong>{r.bring.join(', ')}</strong></div>
            <BandChip band={r.risk.band} kind="risk" />
          </div>
          <details className="why"><summary>Why this time?</summary><p>{r.risk.explanation}</p><p className="muted small">The risk score comes from this unit's history (late openings, BVAS faults, flooding, distance). It is a forecast for planning, not a fact about today.</p></details>
          <a className="btn btn-ghost btn-sm" href={`tel:${r.inecOfficePhone}`}><IconPhone size={16} /> Call INEC ward office</a>
        </section>
      ))}

      <RiderSection riders={riders} buddy={b} onChange={reloadAll} />

      <Link to="/listen" className="guide-cta">
        <IconSpeaker size={22} />
        <span><strong>Play the audio guides to your Rider.</strong> PVC, polling unit, what to bring, the queue and their rights, in English or Pidgin.</span>
      </Link>

      <section className="card">
        <h3 className="h3 h3-ico"><IconMessage size={20} /> Messages</h3>
        <p className="muted small">The same messages arrive on WhatsApp, or by SMS if WhatsApp fails.</p>
        {nudges.data?.length ? (
          <ul className="messages">
            {nudges.data.map((n) => (
              <li key={n.id} className={`msg msg-${n.trigger.startsWith('no_start') ? 'alert' : n.trigger.startsWith('status_voting') ? 'good' : 'plain'}`}>
                <MessageText content={n.content} />
                <span className="msg-meta muted small">{fmtTime(n.createdAt)} · {ago(n.createdAt)} · {n.channel}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No messages yet.</p>}
      </section>

      <Profile b={b} onLogout={onLogout} />
    </Shell>
  )
}

function RiderSection({ riders, buddy, onChange }: { riders: ReturnType<typeof useApi<Rider[]>>; buddy: BuddyT; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setErr(null)
    try { await fn(); onChange() } catch (e) { setErr((e as ApiError).message) } finally { setBusy(null) }
  }
  if (riders.loading && !riders.data) return <Loading what="Loading your Rider" />
  if (!riders.data?.length) return <AddRider buddy={buddy} onDone={onChange} />

  return (
    <>
      {riders.data.map((r) => {
        const done = r.checklist.filter((c) => c.status === 'done').length
        return (
          <section key={r.id} className="card">
            <div className="eyebrow">Your Rider</div>
            <h2 className="h3">{r.name}</h2>
            {r.unit ? <p className="muted small">{r.unit.name} · {r.unit.code}</p> : null}
            {r.unit?.relocated ? <p className="warn-box"><IconAlert size={18} /><span>This polling unit moved: {r.unit.relocationNotice}</span></p> : null}

            <div className="field"><span>PVC</span>
              <div className="seg">
                {(['uncollected', 'confirmed'] as const).map((s) => (
                  <button key={s} className={r.pvcStatus === s ? 'on' : ''} disabled={!!busy}
                    onClick={() => void act(`pvc-${s}`, () => api(`/v1/buddies/me/riders/${r.id}`, { method: 'PATCH', auth: 'buddy', body: { pvcStatus: s } }))}>
                    {s === 'confirmed' ? <><IconCheck size={16} /> Has PVC</> : 'Not collected yet'}
                  </button>
                ))}
              </div>
            </div>

            <div className="progress" aria-label={`${done} of ${r.checklist.length} done`}><i style={{ width: `${(done / Math.max(1, r.checklist.length)) * 100}%` }} /></div>
            <ul className="checklist">
              {r.checklist.map((c) => (
                <li key={c.id} className={`ck ck-${c.status}`}>
                  <span className="ck-box" aria-hidden>{c.status === 'done' ? <IconCheck size={16} strokeWidth={3} /> : c.status === 'escalated' ? <IconArrowUpRight size={15} strokeWidth={2.6} /> : null}</span>
                  <div className="ck-body">
                    <span>{c.label}</span>
                    <span className="muted small">{c.status === 'done' ? `Done ${fmtDate(c.completedAt)}` : c.status === 'escalated' ? 'A volunteer coordinator will call you' : `By ${fmtDate(c.dueAt)}`}</span>
                  </div>
                  {c.status === 'pending' ? (
                    <div className="ck-actions">
                      <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void act(c.id, () => api(`/v1/buddies/me/checklist/${c.id}`, { auth: 'buddy', body: { action: 'done' } }))}>Done</button>
                      <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void act(c.id, () => api(`/v1/buddies/me/checklist/${c.id}`, { auth: 'buddy', body: { action: 'escalate' } }))}>Need help</button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            {err ? <p className="field-error">{err}</p> : null}
            <details className="why">
              <summary>Release code</summary>
              <p>Give <strong>{r.releaseCode}</strong> to {r.name}. They can end the pairing themselves any time by USSD, without you.</p>
              <button className="btn btn-link btn-sm" onClick={() => { if (confirm(`Stop carrying ${r.name}?`)) void act('del', () => api(`/v1/buddies/me/riders/${r.id}`, { method: 'DELETE', auth: 'buddy' })) }}>End pairing</button>
            </details>
          </section>
        )
      })}
    </>
  )
}

function AddRider({ buddy, onDone }: { buddy: BuddyT; onDone: () => void }) {
  const wardCode = buddy.ward?.code ?? buddy.wardCode
  const units = useApi<Unit[]>(wardCode ? `/v1/units?wardCode=${wardCode}` : null)
  const [f, setF] = useState({ name: '', unitCode: buddy.unit?.code ?? buddy.unitCode ?? '', pvcStatus: 'unknown', assistNeeded: false, assistType: 'none', assistConsent: false })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null)
    try { await api('/v1/buddies/me/riders', { auth: 'buddy', body: f }); onDone() } catch (e) { setErr((e as ApiError).message) } finally { setBusy(false) }
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <div className="eyebrow">Add your Rider</div>
      <h2 className="h3">Who will you carry?</h2>
      <p className="muted small">Just a first name or nickname. We don't need their phone number.</p>
      <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Mama Chioma" required maxLength={40} /></label>
      <label className="field"><span>Their polling unit</span>
        <select value={f.unitCode} onChange={(e) => setF({ ...f, unitCode: e.target.value })}>
          {units.data?.map((u) => <option key={u.code} value={u.code}>{u.name} · {u.code}</option>)}
        </select>
      </label>
      <div className="field"><span>PVC</span>
        <div className="seg">{[['unknown', "Don't know"], ['uncollected', 'Not collected'], ['confirmed', 'Has it']].map(([v, l]) => <button type="button" key={v} className={f.pvcStatus === v ? 'on' : ''} onClick={() => setF({ ...f, pvcStatus: v })}>{l}</button>)}</div>
      </div>
      <div className="field"><span>Do they need help on the day?</span>
        <div className="seg">{[['none', 'No'], ['physical', 'Walking help'], ['audio', 'Audio guide'], ['nsl', 'Sign language']].map(([v, l]) => <button type="button" key={v} className={f.assistType === v ? 'on' : ''} onClick={() => setF({ ...f, assistType: v, assistNeeded: v !== 'none', assistConsent: false })}>{l}</button>)}</div>
      </div>
      {f.assistType !== 'none' ? (
        <label className="check">
          <input type="checkbox" checked={f.assistConsent} onChange={(e) => setF({ ...f, assistConsent: e.target.checked })} required />
          <span>{f.name || 'My Rider'} agreed that I can record this, so a trained volunteer can help on the day.</span>
        </label>
      ) : null}
      {err ? <p className="field-error">{err}</p> : null}
      <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Add Rider'}</button>
    </form>
  )
}

function Profile({ b, onLogout }: { b: BuddyT; onLogout: () => void }) {
  return (
    <details className="card">
      <summary className="h3">Your profile and data</summary>
      <p className="muted small">{b.ward?.name} · {b.unit?.name} · messages in {LANGS.find((l) => l.code === b.languagePref)?.label}</p>
      <button className="btn btn-danger btn-sm" onClick={async () => {
        if (!confirm('Delete your Waka Go account? This removes your data and ends your pairing.')) return
        await api('/v1/buddies/me', { method: 'DELETE', auth: 'buddy' }); onLogout()
      }}>Delete my account</button>
    </details>
  )
}
