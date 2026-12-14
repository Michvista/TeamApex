import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { tokens, type ApiError, type Band, type UnitStatusView } from '../lib/api'
import { ago, fmtTime } from '../lib/format'
import { IconAlert, IconArrowLeft, IconBroadcast, IconHome, IconInfo, IconLogout, IconMap, IconPair, IconPin, LogoMark, StatusIcon } from './icons'
import { GuideBar } from './GuideBar'

/** Header border only appears once the page scrolls under it. */
function useScrolled() {
  const [scrolled, setScrolled] = useState(() => typeof window !== 'undefined' && window.scrollY > 4)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 4)
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  return scrolled
}

export function Shell({ children, title, back, actions, header = true }: { children: ReactNode; title?: string; back?: string; actions?: ReactNode; header?: boolean }) {
  const scrolled = useScrolled()
  return (
    <div className="shell">
      {header ? <header className={`topbar ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="topbar-inner">
          {back ? (
            <Link to={back} className="head-icon" aria-label="Back"><IconArrowLeft size={20} /></Link>
          ) : (
            <Link to="/" className="head-logo" aria-label="Waka Go home"><LogoMark size={34} /></Link>
          )}
          {title ? (
            <div className="head-title">
              <Link to="/" className="head-kicker">Waka<b>Go</b></Link>
              <span className="head-name">{title}</span>
            </div>
          ) : (
            <Link to="/" className="brand">Waka<b>Go</b></Link>
          )}
          {actions ? <div className="topbar-actions">{actions}</div> : null}
        </div>
      </header> : null}
      <main className="page"><GuideBar />{children}</main>
      <nav className="tabbar" aria-label="Main">
        <NavLink to="/" end><IconHome size={21} />Home</NavLink>
        <NavLink to="/map"><IconMap size={21} />Map</NavLink>
        <NavLink to="/buddy"><IconPair size={21} />Buddy</NavLink>
        {/* officials' tools only appear for someone logged in to that role */}
        {tokens.get('reporter') ? <NavLink to="/reporter"><IconPin size={21} />Reporter</NavLink> : null}
        {tokens.get('staff') ? <NavLink to="/staff" aria-label="Situation room"><IconBroadcast size={21} />Situation</NavLink> : null}
        <NavLink to="/guide"><IconInfo size={21} />Guide</NavLink>
      </nav>
    </div>
  )
}

export function LogoutButton({ onClick }: { onClick: () => void }) {
  return <button className="head-btn" onClick={onClick}><IconLogout size={17} /><span>Log out</span></button>
}

const BAND_WORD: Record<Band, string> = { red: 'Red', amber: 'Amber', green: 'Green' }
export function BandChip({ band, label, kind = 'readiness' }: { band: Band; label?: string; kind?: 'readiness' | 'risk' }) {
  return (
    <span className={`chip band-${band} ${kind === 'risk' ? 'chip-risk' : ''}`}>
      <i aria-hidden /> {label ?? (kind === 'risk' ? `${BAND_WORD[band]} risk` : BAND_WORD[band])}
    </span>
  )
}

/** Live unit status. Old data is never presented as live (API.md: stale). */
export function StatusCard({ s, big }: { s: UnitStatusView; big?: boolean }) {
  const tone = s.status === 'voting_started' ? 'good' : s.status === 'problem' ? 'bad' : s.status === 'unknown' ? 'muted' : 'mid'
  return (
    <div className={`status-card tone-${s.stale ? 'muted' : tone} ${big ? 'big' : ''}`} aria-live="polite">
      <div className="status-icon"><StatusIcon status={s.status} size={big ? 34 : 28} /></div>
      <div>
        {!s.lastConfirmedAt ? (
          <>
            <div className="status-label">{s.label}</div>
            <div className="status-sub">No reporter update yet today. This changes when an accredited reporter taps.</div>
          </>
        ) : s.stale ? (
          <>
            <div className="status-label">Last confirmed at {fmtTime(s.lastConfirmedAt)}</div>
            <div className="status-sub">{s.label}. No fresh update, so this may have changed.</div>
          </>
        ) : (
          <>
            <div className="status-label">{s.label}</div>
            <div className="status-sub">
              {s.lastConfirmedAt ? <>Confirmed {fmtTime(s.lastConfirmedAt)} · {ago(s.lastConfirmedAt)}</> : 'No reporter update yet today'}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const t = setTimeout(() => setSlow(true), 4000); return () => clearTimeout(t) }, [])
  return (
    <div className="loading" role="status">
      <span className="loading-road" aria-hidden><i /></span>
      <p>{what}…</p>
      {slow ? <p className="muted small">The server is waking up. This can take up to a minute the first time.</p> : null}
    </div>
  )
}

export function ErrorBox({ error, retry }: { error: ApiError | Error | null; retry?: () => void }) {
  if (!error) return null
  return (
    <div className="error-box" role="alert">
      <IconAlert size={20} /><strong>Something no work.</strong> <span>{error.message}</span>
      {retry ? <button className="btn btn-ghost btn-sm" onClick={retry}>Try again</button> : null}
    </div>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  )
}

export function DemoNote({ children }: { children: ReactNode }) {
  return <p className="demo-note"><IconInfo size={15} /><span>{children}</span></p>
}
