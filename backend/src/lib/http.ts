import { env } from '../config/env.js';

/** fetch with a hard timeout so a slow provider can never hang a worker. */
export function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = env.HTTP_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
}
