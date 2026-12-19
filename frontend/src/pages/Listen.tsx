import { useState } from 'react'
import { Link } from 'react-router-dom'
import { API_URL } from '../lib/api'
import { useApi } from '../lib/hooks'
import { ErrorBox, Loading, Shell } from '../components/ui'
import { IconInfo } from '../components/icons'

interface Media { id: string; kind: string; topic: string; language: string | null; url: string; reviewedBy: string | null }

const TOPICS: { topic: string; title: string; about: string }[] = [
  { topic: 'pvc_collection', title: 'Collect your voter card (PVC)', about: 'Where to collect it, what to take, and that it is free.' },
  { topic: 'find_unit', title: 'Find your polling unit', about: 'Where you vote, how to check it, and what if it moves.' },
  { topic: 'what_to_bring', title: 'What to bring', about: 'Your PVC, water, something to sit on. No party logos.' },
  { topic: 'queue', title: 'In the queue', about: 'Come early. Older, pregnant and disabled voters can ask to go first.' },
  { topic: 'rights', title: 'Your rights at the polling unit', about: 'Your vote is secret, never sell it, and you may bring someone to help.' },
]
const LANGS = [{ code: 'en', label: 'English' }, { code: 'pcm', label: 'Pidgin' }] as const

/** Only files we actually host: generated, team-reviewed audio served from /audio. */
function playable(m: Media): string | null {
  const i = m.url.indexOf('/audio/')
  return m.kind === 'audio' && i >= 0 && m.reviewedBy ? `${API_URL}${m.url.slice(i)}` : null
}

export default function Listen() {
  const media = useApi<Media[]>('/v1/media?kind=audio')
  const [lang, setLang] = useState<'en' | 'pcm'>(() => (navigator.language?.startsWith('pcm') ? 'pcm' : 'en'))

  return (
    <Shell title="Listen">
      <section>
        <div className="eyebrow">Audio guides</div>
        <h1 className="h1">Listen instead of reading</h1>
        <p className="muted">Short spoken guides for voters who find reading hard. Buddies can play them to their Rider. Each one is short.</p>
      </section>

      <div className="seg seg-lg" role="group" aria-label="Language">
        {LANGS.map((l) => <button key={l.code} type="button" aria-pressed={lang === l.code} onClick={() => setLang(l.code)}>{l.label}</button>)}
      </div>

      {media.loading && !media.data ? <Loading what="Loading audio guides" /> : media.error && !media.data ? <ErrorBox error={media.error} retry={() => media.reload()} /> : (
        <ol className="listen-list">
          {TOPICS.map((t) => {
            const m = media.data?.find((x) => x.topic === t.topic && x.language === lang)
            const src = m && playable(m)
            return (
              <li key={t.topic} className="card listen-item">
                <h2 className="h3">{t.title}</h2>
                <p className="muted small">{t.about}</p>
                {src ? <audio controls preload="none" src={src} aria-label={`${t.title}, ${lang === 'pcm' ? 'Pidgin' : 'English'}`} /> : <p className="muted small">Not recorded in this language yet.</p>}
              </li>
            )
          })}
        </ol>
      )}

      <p className="muted small"><IconInfo size={14} /> Hausa, Yoruba and Igbo recordings are waiting for native-speaker review, so they are not published yet. Voices are AI-generated (YarnGPT) from scripts the team wrote and checked.</p>
      <p className="center"><Link to="/">Back to home</Link></p>
    </Shell>
  )
}
