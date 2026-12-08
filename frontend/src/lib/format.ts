const tz = 'Africa/Lagos'

export const fmtTime = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('en-NG', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)) : '—'

export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('en-NG', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : '—'

export const fmtDateTime = (iso: string | null | undefined) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : '—')

export function ago(iso: string | null | undefined) {
  if (!iso) return ''
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h ago` : fmtDate(iso)
}

export const nf = (n: number) => new Intl.NumberFormat('en-NG').format(n)

export const LANGS = [
  { code: 'pcm', label: 'Pidgin' },
  { code: 'en', label: 'English' },
  { code: 'ha', label: 'Hausa' },
  { code: 'yo', label: 'Yorùbá' },
  { code: 'ig', label: 'Igbo' },
] as const
