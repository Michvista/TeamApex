import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Shell } from '../components/ui'
import { IconArrowUpRight, IconBallot, IconClock, IconHome, IconInfo, IconMap, IconSpeaker, IconPair, IconPin, IconShield, JourneyArt, LogoMark } from '../components/icons'

function Door({ to, kind, icon, title, children }: { to: string; kind: string; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <Link to={to} className={`door door-${kind}`}>
      <span className="door-icon">{icon}</span>
      <IconArrowUpRight className="door-go" size={20} />
      <strong>{title}</strong>
      <span>{children}</span>
    </Link>
  )
}

export default function Home() {
  return (
    <Shell header={false}>
      <section className="hero hero-bleed">
        <div className="hero-inner">
          <div className="hero-brand"><LogoMark size={32} /><span>Waka<b>Go</b></span></div>
          <div className="eyebrow"><IconPin size={14} /> Nnewi pilot · Anambra</div>
          <h1 className="display">Ready. There.<br /><em>Till it counts.</em></h1>
          <p className="lede">Waka Go gets one neighbour ready to vote, warns them when their polling unit is late, and keeps them from going home before voting starts.</p>
          <JourneyArt />
        </div>
      </section>

      <Link to="/guide" className="guide-cta">
        <IconInfo size={22} />
        <span><strong>First time here?</strong> Take the 5-minute guided tour of the whole journey.</span>
        <IconArrowUpRight size={18} />
      </Link>

      <div className="doors">
        <Door to="/buddy" kind="buddy" icon={<IconPair size={26} />} title="I want to carry someone">
          Become a Buddy. Help one person get their PVC and vote.
        </Door>
        <Door to="/map" kind="map" icon={<IconMap size={26} />} title="Check my area">
          See which wards are not ready and your polling unit's live status.
        </Door>
      </div>

      <Link to="/listen" className="guide-cta">
        <IconSpeaker size={22} />
        <span><strong>Prefer to listen?</strong> Short audio guides in English and Pidgin: PVC, your polling unit, your rights.</span>
        <IconArrowUpRight size={18} />
      </Link>

      <section className="how">
        <h2 className="h2">How it works</h2>
        <ol className="phases">
          <li className="phase">
            <span className="phase-num"><IconHome size={20} /></span>
            <strong>Carry <small>weeks before</small></strong>
            <p>A Buddy pairs with one Rider and works through a short checklist: PVC, polling unit, deadline.</p>
          </li>
          <li className="phase">
            <span className="phase-num"><IconClock size={20} /></span>
            <strong>Waka <small>48 h before</small></strong>
            <p>Each unit gets a risk forecast from its history, so the Buddy knows when to leave and what to bring.</p>
          </li>
          <li className="phase">
            <span className="phase-num"><IconBallot size={20} /></span>
            <strong>Stay <small>election day</small></strong>
            <p>Reporters tap the unit's status. Buddies get a nudge in Pidgin or English. Late units alert INEC and observers.</p>
          </li>
        </ol>
        <p className="trust"><IconShield size={20} /> Nonpartisan. No candidate content. Information only: Waka Go never transports voters.</p>
      </section>

      <p className="officials muted small">
        Accredited observer? <Link to="/reporter">Reporter login</Link>
        <span aria-hidden> · </span>
        INEC or CSO desk? <Link to="/staff">Situation room login</Link>
      </p>
    </Shell>
  )
}
