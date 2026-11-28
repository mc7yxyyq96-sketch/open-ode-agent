/**
 * t261u (「没连接的模型不要出现在模型选择器里」): is a keyless model server (Ollama, LM Studio, vLLM … — a connection
 * that needs no key) answering right now? A server that is not running is not connected, so the pickers leave its
 * models out (ProviderInfo.reachable = false). Any HTTP answer counts as reachable (even 401/404); a refused
 * connection or a timeout does not. Results are cached per base URL; a stale entry is refreshed in the background
 * (the cached answer is used meanwhile); a base URL never seen is probed before /api/config answers (≤ timeout).
 * Only reachability changes: model calls never consult this, so a slow probe can never block a chat.
 */
type Fetch = typeof globalThis.fetch

export interface ReachOptions {
  fetch?: Fetch
  timeoutMs?: number
  okTtlMs?: number
  failTtlMs?: number
  now?: () => number
}

export interface LocalReach {
  /** last known answer for a base URL (undefined = never probed) */
  known(baseURL: string): boolean | undefined
  /** probe the never-seen base URLs (awaited) and refresh stale ones (background) */
  warm(conns: { baseURL: string; keySource?: string }[]): Promise<void>
  /** `{ reachable: false }` for a keyless connection whose server did not answer, else nothing */
  flag(c: { baseURL: string; keySource?: string } | undefined): { reachable?: false }
}

export function createLocalReach(o: ReachOptions = {}): LocalReach {
  const timeoutMs = o.timeoutMs ?? 1200
  const okTtl = o.okTtlMs ?? 60_000
  const failTtl = o.failTtlMs ?? 20_000
  const now = o.now ?? Date.now
  const cache = new Map<string, { ok: boolean; at: number }>()
  const inflight = new Map<string, Promise<void>>()
  const key = (u: string) => u.replace(/\/+$/, '')
  const probe = (u: string): Promise<void> => {
    const k = key(u)
    const running = inflight.get(k)
    if (running) return running
    const p = (async () => {
      let ok = false
      try {
        const r = await (o.fetch ?? globalThis.fetch)(`${k}/models`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
        ok = typeof r?.status === 'number'
        await r?.body?.cancel?.().catch(() => {})
      } catch {
        ok = false
      }
      if (cache.size > 64) cache.delete(cache.keys().next().value!)
      cache.set(k, { ok, at: now() })
    })().finally(() => inflight.delete(k))
    inflight.set(k, p)
    return p
  }
  const keyless = (c: { baseURL: string; keySource?: string } | undefined): c is { baseURL: string; keySource?: string } => !!c && c.keySource === 'none' && /^https?:\/\//i.test(c.baseURL)
  return {
    known: (u) => cache.get(key(u))?.ok,
    async warm(conns) {
      const first: Promise<void>[] = []
      for (const c of conns) {
        if (!keyless(c)) continue
        const hit = cache.get(key(c.baseURL))
        if (!hit) first.push(probe(c.baseURL))
        else if (now() - hit.at > (hit.ok ? okTtl : failTtl)) void probe(c.baseURL)
      }
      await Promise.all(first)
    },
    flag: (c) => (keyless(c) && cache.get(key(c.baseURL))?.ok === false ? { reachable: false } : {}),
  }
}
