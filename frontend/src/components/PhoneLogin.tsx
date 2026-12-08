import { useState, type FormEvent } from 'react'
import { api, ApiError, tokens, type Kind } from '../lib/api'

type As = 'buddy' | 'reporter' | 'staff'

/** One-tap demo logins put demo phone numbers on screen: only in demo builds (VITE_DEMO=true). */
export const DEMO = import.meta.env.VITE_DEMO === 'true'
export interface VerifyResult { token: string; kind: Kind; registered: boolean }

/** Phone + one-time code login (API.md §1). On staging the code comes back as devCode and is filled in. */
export function PhoneLogin({ as, onDone, demo }: { as: As; onDone: (r: VerifyResult & { phone: string }) => void; demo?: { phone: string; who: string }[] }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [devCode, setDevCode] = useState<string | null>(null)

  const clean = (p: string) => p.replace(/\D/g, '').replace(/^234/, '0')

  async function request(e?: FormEvent, p = phone) {
    e?.preventDefault()
    setBusy(true); setErr(null)
    try {
      const r = await api<{ sent: boolean; devCode?: string }>('/v1/auth/otp/request', { body: { phone: clean(p) } })
      setPhone(clean(p))
      setStep('code')
      if (r.devCode) { setDevCode(r.devCode); setCode(r.devCode) }
    } catch (e) {
      const a = e as ApiError
      setErr(a.fieldErrors?.phone?.[0] ?? a.message)
    } finally { setBusy(false) }
  }

  async function verify(e?: FormEvent) {
    e?.preventDefault()
    setBusy(true); setErr(null)
    try {
      const r = await api<VerifyResult>('/v1/auth/otp/verify', { body: { phone, code: code.trim(), as } })
      tokens.set(r.kind, r.token)
      onDone({ ...r, phone })
    } catch (e) {
      setErr((e as ApiError).message)
    } finally { setBusy(false) }
  }

  return (
    <div className="card login">
      {step === 'phone' ? (
        <form onSubmit={request}>
          <label className="field">
            <span>Phone number</span>
            <input inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} required />
          </label>
          {err ? <p className="field-error" role="alert">{err}</p> : null}
          <button className="btn btn-primary btn-block" disabled={busy || clean(phone).length < 11}>{busy ? 'Sending…' : 'Send me a code'}</button>
          {DEMO && demo?.length ? (
            <div className="demo-logins">
              <span className="muted small">Demo logins</span>
              {demo.map((d) => (
                <button type="button" key={d.phone} className="btn btn-ghost btn-sm" onClick={() => { setPhone(d.phone); void request(undefined, d.phone) }}>
                  {d.who}
                </button>
              ))}
            </div>
          ) : null}
        </form>
      ) : (
        <form onSubmit={verify}>
          <p className="muted">We sent a 6-digit code to <strong>{phone}</strong>.</p>
          <label className="field">
            <span>Code</span>
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
          </label>
          {devCode ? <p className="demo-note">Staging: code {devCode} filled in for you. Real users get it by SMS.</p> : null}
          {err ? <p className="field-error" role="alert">{err}</p> : null}
          <button className="btn btn-primary btn-block" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Continue'}</button>
          <button type="button" className="btn btn-link" onClick={() => { setStep('phone'); setCode(''); setDevCode(null) }}>Use another number</button>
        </form>
      )}
    </div>
  )
}
