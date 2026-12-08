export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:4000'

export type Kind = 'buddy' | 'reporter' | 'staff' | 'phone'
export type Band = 'red' | 'amber' | 'green'
export type Lang = 'en' | 'pcm' | 'ha' | 'yo' | 'ig'

export class ApiError extends Error {
  status: number
  code: string
  details?: { fieldErrors?: Record<string, string[]> } & Record<string, unknown>
  constructor(status: number, code: string, message: string, details?: ApiError['details']) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
  get fieldErrors() {
    return this.details?.fieldErrors ?? {}
  }
}

const KEY = (k: Kind) => `wakago.token.${k}`
export const tokens = {
  get: (k: Kind) => localStorage.getItem(KEY(k)),
  set: (k: Kind, t: string) => localStorage.setItem(KEY(k), t),
  clear: (k: Kind) => localStorage.removeItem(KEY(k)),
}

type Opts = { method?: string; body?: unknown; auth?: Kind; signal?: AbortSignal; timeoutMs?: number }

export async function api<T = unknown>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.auth) {
    const t = tokens.get(opts.auth)
    if (t) headers.Authorization = `Bearer ${t}`
  }
  // the free staging server can take ~60 s to wake up
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 75000)
  opts.signal?.addEventListener('abort', () => ctl.abort())
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctl.signal,
    })
  } catch (e) {
    if (opts.signal?.aborted) throw e
    throw new ApiError(0, 'network', navigator.onLine ? 'Server no dey answer. Try again.' : 'You are offline.')
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const e = data?.error
    if (res.status === 401 && opts.auth) tokens.clear(opts.auth)
    throw new ApiError(res.status, e?.code ?? 'internal', e?.message ?? `Request failed (${res.status})`, e?.details)
  }
  return data as T
}

// ---------- shared shapes (docs/API.md) ----------
export interface Risk { score: number; band: Band; explanation: string; topReasons: string[] }
export type UnitStatus = 'unknown' | 'materials_arrived' | 'bvas_ok' | 'voting_started' | 'problem'
export interface UnitStatusView { inecPuCode: string; name: string; status: UnitStatus; label: string; lastConfirmedAt: string | null; votingStartedAt: string | null; stale: boolean; text?: string }
export interface Unit { code: string; name: string; address: string; lat: number | null; lng: number | null; relocated: boolean; relocationNotice: string | null; risk: Risk | null; status: UnitStatus; statusUpdatedAt: string | null; votingStartedAt: string | null }
export interface Ward { code: string; name: string; lga: string; state: string; registeredVoters: number; pvcCoveragePct: number; historicalTurnoutPct: number; unitCount: number; relocatedUnitCount: number; readinessScore: number; readinessBand: Band; riskScore: number; riskBand: Band; updatedAt: string }
export interface ChecklistItem { id: string; key: string; label: string; status: 'pending' | 'done' | 'escalated'; dueAt: string; completedAt: string | null }
export interface Rider { id: string; name: string; pvcStatus: 'unknown' | 'confirmed' | 'uncollected'; assistNeeded: boolean; assistType: 'none' | 'audio' | 'nsl' | 'physical'; availability: string; releaseCode: string; unit: { code: string; name: string; relocated: boolean; relocationNotice: string | null } | null; checklist: ChecklistItem[]; assist: { status: string; type: string } | null }
/** The real backend returns nested `ward`/`unit` only; the mock also sends the flat codes. */
export interface Buddy { id: string; name: string; wardCode?: string; unitCode?: string; languagePref: Lang; literacyLevel: string; availability: string; pvcConfirmed: boolean; unit?: { code: string; name: string } | null; ward?: { code: string; name: string } }
export interface Nudge { id: string; trigger: string; content: string; channel: string; state: string; createdAt: string; deliveredAt: string | null; readAt: string | null }
export interface Briefing { election: { id: string; name: string; date: string }; riders: { riderId: string; riderName: string; unit: { code: string; name: string; address: string }; risk: Risk; recommendedArrival: string; inecOfficePhone: string; bring: string[]; status: UnitStatusView }[] }
/** GET /v1/admin/escalations row (EscalationLog with unit and ward). */
export interface Escalation {
  id: string; kind: 'no_start' | 'problem'; triggeredAt: string; thresholdTime: string; lastStatus: UnitStatus
  recipients?: unknown; notifiedAt: string | null; attempts: number; lastError: string | null
  acknowledged: boolean; acknowledgedBy?: string | null; acknowledgedAt: string | null
  unit: { inecPuCode: string; name: string; ward: { inecWardCode: string; name: string; lga: string } }
}
