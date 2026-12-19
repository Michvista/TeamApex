import { Link, useNavigate } from 'react-router-dom'
import { Shell } from '../components/ui'
import { IconArrowRight, IconInfo, IconMessage, IconPhone, IconShield, IconSpeaker } from '../components/icons'
import { TOUR, tour } from '../lib/tour'

export default function Guide() {
  const nav = useNavigate()
  const start = (i: number) => { tour.set(i); nav(TOUR[i].path) }

  return (
    <Shell title="Guide">
      <section>
        <div className="eyebrow"><IconInfo size={14} /> Demo guide · about 5 minutes</div>
        <h1 className="h1">How to find your way around</h1>
        <p className="muted">Waka Go has three kinds of user: <strong>voters</strong> checking their area, <strong>Buddies</strong> helping one neighbour (their Rider) vote, and <strong>reporters</strong> at polling units who tap what is happening. Officials see it all in the situation room.</p>
        <p className="muted">Follow the steps in order. A bar at the top of each page tells you what to do and takes you to the next step.</p>
        <button className="btn btn-primary btn-block" onClick={() => start(0)}>Start the tour <IconArrowRight size={18} /></button>
      </section>

      <ol className="guide-steps">
        {TOUR.map((s, i) => (
          <li key={s.path} className="card guide-step">
            <div className="row-between">
              <span className="guide-num" aria-hidden>{i + 1}</span>
              <span className="muted small">{s.who}</span>
            </div>
            <h2 className="h3">{s.title}</h2>
            <p><strong>Do:</strong> {s.todo}</p>
            <p className="muted"><strong>You'll see:</strong> {s.see}</p>
            <button className="btn btn-ghost btn-sm" onClick={() => start(i)}>Go to step {i + 1}</button>
          </li>
        ))}
      </ol>

      <section className="card">
        <h2 className="h3">Good to know</h2>
        <ul className="guide-notes">
          <li><strong>Election day.</strong> The demo election counts as <em>today</em> on every day of the judging window, so reporter taps and live status work whenever you visit.</li>
          <li><strong>Demo data.</strong> Polling units and wards are real INEC records for Nnewi North and Nnewi South (Anambra). Every person, phone number and statistic is made up.</li>
          <li><strong>Demo logins.</strong> On this demo site, one-time codes appear on screen instead of by SMS.</li>
          <li><IconMessage size={16} /> <strong>WhatsApp.</strong> Send <code>join grow-affect</code> to +1 415 523 8886 (Twilio sandbox), then sign up as a Buddy with the same number to get messages there.</li>
          <li><IconPhone size={16} /> <strong>No smartphone?</strong> Reporters and voters can also use USSD and SMS. These run on the Africa's Talking sandbox, so they can't be dialled from a real phone yet.</li>
          <li><IconSpeaker size={16} /> <strong>Can't read easily?</strong> <Link to="/listen">Audio guides</Link> in English and Pidgin cover the PVC, the polling unit, what to bring, the queue and voters' rights.</li>
          <li><IconShield size={16} /> <strong>Nonpartisan.</strong> Waka Go only handles logistics. It never mentions parties or candidates, and never transports voters.</li>
        </ul>
      </section>

      <p className="center"><Link to="/">Back to home</Link></p>
    </Shell>
  )
}
