import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { TOUR, tour } from '../lib/tour'
import { IconArrowLeft, IconArrowRight } from './icons'

/** While the demo tour is running, shows the current step's instruction with Back / Next. */
export function GuideBar() {
  const { pathname } = useLocation()
  const nav = useNavigate()
  const [step, setStep] = useState<number | null>(() => tour.get())

  useEffect(() => setStep(tour.get()), [pathname])
  if (step === null || !TOUR[step] || pathname === '/guide') return null

  const s = TOUR[step]
  const go = (i: number | null) => {
    tour.set(i)
    setStep(i)
    if (i === null) return
    nav(i >= TOUR.length ? '/guide' : TOUR[i].path)
  }
  const last = step === TOUR.length - 1
  const here = pathname === s.path

  return (
    <aside className="guidebar" aria-label="Demo guide">
      <div className="guidebar-top">
        <span className="eyebrow">Step {step + 1} of {TOUR.length} · {s.title}</span>
        <button className="btn btn-link btn-sm" onClick={() => go(null)}>End tour</button>
      </div>
      {here ? <p>{s.todo}</p> : <p>This step is on another page. <Link to={s.path}>Go there</Link></p>}
      <div className="guidebar-nav">
        <button className="btn btn-ghost btn-sm" disabled={step === 0} onClick={() => go(step - 1)}><IconArrowLeft size={16} /> Back</button>
        <Link to="/guide" className="btn btn-link btn-sm">All steps</Link>
        {last
          ? <button className="btn btn-primary btn-sm" onClick={() => { go(null); nav('/guide') }}>Finish</button>
          : <button className="btn btn-primary btn-sm" onClick={() => go(step + 1)}>Next <IconArrowRight size={16} /></button>}
      </div>
    </aside>
  )
}
