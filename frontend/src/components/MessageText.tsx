/**
 * Renders a nudge (written for WhatsApp/SMS as plain text) as readable HTML:
 * - line breaks become paragraphs
 * - an inline numbered list ("… 1. Do this. 2. Do that.")
 *   is put on separate lines ("1. …", "2. …"), the way a chat app shows it
 * - WhatsApp *bold* becomes <strong>
 * The text itself is never changed, only laid out.
 */
import { Fragment, type ReactNode } from 'react'

type Block = { kind: 'p'; text: string } | { kind: 'ol'; items: string[] }

/** Positions of "1. ", "2. ", … in order. Needs at least two to count as a list. */
function listMarkers(text: string) {
  const out: { at: number; end: number }[] = []
  const re = /(^|\s)(\d{1,2})\.\s+/g
  let next = 1
  for (let m; (m = re.exec(text)); ) {
    if (Number(m[2]) !== next) continue
    out.push({ at: m.index + m[1].length, end: re.lastIndex })
    next++
  }
  return out.length >= 2 ? out : []
}

/** The last list item usually runs on into closing sentences: keep only its first sentence. */
function splitLastItem(text: string): [string, string] {
  const m = /[.!?](\s+)(?=[A-Z])/.exec(text)
  return m ? [text.slice(0, m.index + 1), text.slice(m.index + 1 + m[1].length)] : [text, '']
}

export function parseMessage(content: string): Block[] {
  const blocks: Block[] = []
  const lines = content.replace(/\r\n?/g, '\n').split(/\n+/).map((l) => l.trim()).filter(Boolean)

  // items on their own lines ("1. …\n2. …") are merged so the inline parser sees one list
  const joined: string[] = []
  for (const l of lines) {
    if (/^\d{1,2}\.\s/.test(l) && joined.length) joined[joined.length - 1] += ' ' + l
    else joined.push(l)
  }

  for (const line of joined) {
    const marks = listMarkers(line)
    if (!marks.length) { blocks.push({ kind: 'p', text: line }); continue }
    const intro = line.slice(0, marks[0].at).trim()
    if (intro) blocks.push({ kind: 'p', text: intro })
    const items = marks.map((mk, i) => line.slice(mk.end, marks[i + 1]?.at ?? line.length).trim())
    const [last, outro] = splitLastItem(items.pop()!)
    blocks.push({ kind: 'ol', items: [...items, last] })
    if (outro) blocks.push({ kind: 'p', text: outro })
  }
  return blocks
}

/** WhatsApp-style *bold*, as a chat app shows it. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*[^*\n]+\*)/g).map((p, i) =>
    /^\*[^*]+\*$/.test(p) ? <strong key={i}>{p.slice(1, -1)}</strong> : <Fragment key={i}>{p}</Fragment>,
  )
}

/** Plain chat-message layout: paragraphs, and list items on their own lines as "1. …". */
export function MessageText({ content }: { content: string }) {
  return (
    <div className="msg-body">
      {parseMessage(content).map((b, i) =>
        b.kind === 'p' ? <p key={i}>{inline(b.text)}</p> : (
          <p key={i}>{b.items.map((it, j) => <Fragment key={j}>{j ? <br /> : null}{j + 1}. {inline(it)}</Fragment>)}</p>
        ),
      )}
    </div>
  )
}
