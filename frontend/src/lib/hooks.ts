import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, type Kind } from './api'

/** Fetch on mount (and when `path` changes); optional polling. `path = null` skips. */
export function useApi<T>(path: string | null, opts: { auth?: Kind; pollMs?: number } = {}) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(!!path)
  const seq = useRef(0)

  const load = useCallback(async (quiet = false) => {
    if (!path) return
    const n = ++seq.current
    if (!quiet) setLoading(true)
    try {
      const d = await api<T>(path, { auth: opts.auth })
      if (n === seq.current) { setData(d); setError(null) }
    } catch (e) {
      if (n === seq.current) setError(e as ApiError)
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }, [path, opts.auth])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!opts.pollMs || !path) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(true) }, opts.pollMs)
    return () => clearInterval(t)
  }, [load, opts.pollMs, path])

  return { data, error, loading, reload: load, setData }
}

export function useOnline() {
  const [online, set] = useState(navigator.onLine)
  useEffect(() => {
    const up = () => set(true)
    const down = () => set(false)
    addEventListener('online', up)
    addEventListener('offline', down)
    return () => { removeEventListener('online', up); removeEventListener('offline', down) }
  }, [])
  return online
}
