/**
 * Offline tap queue for the reporter tracker (API.md §4, Build Doc §8).
 * Every tap is written here FIRST, then sent. Entries leave the queue only
 * when the server accepts them or rejects them permanently.
 */
import { openDB, type IDBPDatabase } from 'idb'
import { api, ApiError, type UnitStatus } from './api'

export interface QueuedTap { clientId: string; status: Exclude<UnitStatus, 'unknown'>; clientTimestamp: string; attempts: number; lastError?: string }
export interface SyncResult { clientId: string; ok: boolean; syncedLate?: boolean; duplicate?: boolean; error?: string }

let dbp: Promise<IDBPDatabase> | null = null
const db = () => (dbp ??= openDB('wakago-tracker', 1, { upgrade: (d) => d.createObjectStore('taps', { keyPath: 'clientId' }) }))

export async function enqueue(status: QueuedTap['status']): Promise<QueuedTap> {
  const tap: QueuedTap = { clientId: crypto.randomUUID(), status, clientTimestamp: new Date().toISOString(), attempts: 0 }
  await (await db()).put('taps', tap)
  return tap
}

export async function pending(): Promise<QueuedTap[]> {
  const all = (await (await db()).getAll('taps')) as QueuedTap[]
  return all.sort((a, b) => a.clientTimestamp.localeCompare(b.clientTimestamp))
}

/** Errors that will never succeed on retry: drop them and tell the reporter. */
const permanent = (msg = '') => /older than|only accepted on election day|in the future|not verified|invalid/i.test(msg)

let running: Promise<{ sent: SyncResult[]; dropped: SyncResult[] }> | null = null

/** Drain the queue through POST /v1/tracker/sync. Safe to call often: replays are idempotent on clientId. */
export function flush() {
  return (running ??= (async () => {
    const sent: SyncResult[] = []
    const dropped: SyncResult[] = []
    try {
      const d = await db()
      const queue = await pending()
      for (let i = 0; i < queue.length; i += 100) {
        const batch = queue.slice(i, i + 100)
        let results: SyncResult[]
        try {
          ;({ results } = await api<{ results: SyncResult[] }>('/v1/tracker/sync', {
            auth: 'reporter',
            body: { taps: batch.map(({ clientId, status, clientTimestamp }) => ({ clientId, status, clientTimestamp })) },
            timeoutMs: 20000,
          }))
        } catch (e) {
          // offline or server down: keep everything, try later
          for (const t of batch) await d.put('taps', { ...t, attempts: t.attempts + 1, lastError: (e as Error).message })
          if (e instanceof ApiError && e.status === 401) throw e
          break
        }
        for (const r of results) {
          if (r.ok) { await d.delete('taps', r.clientId); sent.push(r) }
          else if (permanent(r.error)) { await d.delete('taps', r.clientId); dropped.push(r) }
          else {
            const t = batch.find((x) => x.clientId === r.clientId)
            if (t) await d.put('taps', { ...t, attempts: t.attempts + 1, lastError: r.error })
          }
        }
      }
    } finally {
      running = null
    }
    return { sent, dropped }
  })())
}
