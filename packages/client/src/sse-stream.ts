import { ApiError, type Subscription } from './client'
import { SSEParser, type SSEMessage } from './sse'

export type OpeningStreamMap = Map<string, Set<Promise<void>>>

/** Record an in-flight `subscribe(id)` connection handshake so an immediate mutation on `id` lets the listener attach first. */
export function trackOpeningStream(map: OpeningStreamMap, id: string): () => void {
  let resolveReady!: () => void
  const p = new Promise<void>((r) => {
    resolveReady = r
  })
  let set = map.get(id)
  if (!set) {
    set = new Set()
    map.set(id, set)
  }
  set.add(p)
  let settled = false
  return () => {
    if (settled) return
    settled = true
    resolveReady()
    const cur = map.get(id)
    if (cur) {
      cur.delete(p)
      if (!cur.size) map.delete(id)
    }
  }
}

/** Wait up to 100 ms for any in-flight `subscribe(id)` request on this client to receive its `hello` / response headers. */
export async function waitForOpeningStream(map: OpeningStreamMap, id: string): Promise<void> {
  const set = map.get(id)
  if (!set?.size) return
  const all = Promise.all([...set]).then(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<void>((r) => {
    timer = setTimeout(r, 100)
    timer.unref?.()
  })
  try {
    await Promise.race([all, cap])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function openSseSubscription(o: {
  url: string
  token: string
  fetchImpl: typeof fetch
  errorText: string
  onMessage: (m: SSEMessage) => void
  onReady?: () => void
}): Subscription {
  const ac = new AbortController()
  let live = true
  const markReady = () => o.onReady?.()
  const run = async (): Promise<void> => {
    let res: Response
    try {
      res = await o.fetchImpl(o.url, {
        headers: { Authorization: `Bearer ${o.token}`, Accept: 'text/event-stream' },
        signal: ac.signal,
      })
    } catch (e) {
      markReady()
      if (!live || ac.signal.aborted) return
      throw e
    }
    if (!live) {
      markReady()
      return
    }
    if (!res.ok || !res.body) {
      markReady()
      throw new ApiError(res.status, o.errorText)
    }
    const parser = new SSEParser((m) => {
      if (!live) return
      if (m.event === 'message' || m.event === 'hello') markReady()
      o.onMessage(m)
    })
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    try {
      for (;;) {
        if (!live) break
        const { value, done } = await reader.read()
        markReady()
        if (done || !live) break
        parser.push(dec.decode(value, { stream: true }))
      }
    } catch (e: any) {
      markReady()
      // Server shutdown (`closeAllConnections`) or `sub.close()` aborts an already-open SSE stream cleanly
      const code = e?.code ?? e?.cause?.code
      if (!live || ac.signal.aborted || code === 'UND_ERR_SOCKET' || e?.name === 'AbortError' || e?.message === 'terminated') return
      throw e
    } finally {
      markReady()
      try {
        reader.releaseLock()
      } catch {}
    }
  }
  const done = run()
  // Prevent Node's unhandledRejection crash when callers don't attach `.catch` to `sub.done`
  done.catch(() => {})
  return {
    close: () => {
      live = false
      markReady()
      ac.abort()
    },
    done,
  }
}
