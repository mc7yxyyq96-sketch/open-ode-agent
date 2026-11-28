/**
 * BL-375: one Quick Ask question against the app's own server (create the chat if needed, subscribe, send, stream
 * the answer into the mini window). No Electron here, so it runs against a real server in tests.
 */

export type QuickAskServer = { url: string; token: string }
export type QuickAskState = Record<string, unknown>

export type QuickAskTurn = {
  server: QuickAskServer
  /** the full message (question + attached paths note) */
  text: string
  /** the chat this mini window used last, if any */
  sessionId?: string
  /** working folder for new Quick Ask chats (an empty folder under the app data, created on first use) */
  cwd: string
  /** ends the whole ask (hidden window, Stop, a newer question) */
  signal: AbortSignal
  push(state: QuickAskState): void
  /** called whenever the ask settles on a chat (a new one too) */
  onSession(id: string | undefined): void
  /** the server took the question (the attachments went with it) */
  onSent?(): void
  /** mini-window words (already in the user's language) */
  words: { failed: string; chatGone: string; chatBusy: string }
  fetch?: typeof globalThis.fetch
}

export function readSseLines(chunk: string, carry: { buf: string }, onData: (data: string) => void) {
  carry.buf += chunk
  let i
  while ((i = carry.buf.indexOf('\n')) >= 0) {
    let line = carry.buf.slice(0, i)
    carry.buf = carry.buf.slice(i + 1)
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (line.startsWith('data:')) onData(line.slice(5).trim())
  }
}

type Attempt = { kind: 'gone' } | { kind: 'busy' } | { kind: 'end'; sent: boolean }

/**
 * Resolves with `sent: true` once the question reached the server (the caller then drops the attachments).
 * The chat used last is kept unless it is gone (removed in the main window: 404) or still busy with an earlier
 * question (window hidden mid-answer, an approval waiting); then the question goes to a new chat, once, and the end
 * says why. The busy turn is left alone: it keeps running or waiting in the main window.
 */
export async function runQuickAskTurn(a: QuickAskTurn): Promise<{ sent: boolean }> {
  const { signal, push } = a
  let sessionId = a.sessionId
  let note = ''
  try {
    for (let tries = 0; tries < 2; tries++) {
      if (!sessionId) {
        sessionId = await createChat(a)
        if (!sessionId) return { sent: false }
      }
      const r = await attempt(a, sessionId, note, tries === 0)
      if (r.kind === 'end') return { sent: r.sent }
      note = a.words[r.kind === 'gone' ? 'chatGone' : 'chatBusy']
      sessionId = undefined
      a.onSession(undefined)
    }
    return { sent: false }
  } catch (e) {
    // stopped / hidden / a newer question: those paths update the window themselves
    if (signal.aborted) return { sent: false }
    push({ phase: 'error', text: e instanceof Error ? e.message : a.words.failed })
    return { sent: false }
  }
}

async function createChat(a: QuickAskTurn): Promise<string | undefined> {
  const created = await (a.fetch ?? globalThis.fetch)(`${a.server.url}/api/sessions`, { method: 'POST', headers: jsonHeaders(a.server), body: JSON.stringify({ cwd: a.cwd }), signal: a.signal })
  if (!created.ok) {
    const err = (await created.json().catch(() => ({}))) as { error?: string }
    a.push({ phase: 'error', text: err.error || a.words.failed })
    return undefined
  }
  const id = ((await created.json()) as { meta: { id: string } }).meta.id
  a.onSession(id)
  a.push({ phase: 'status', text: '', sessionId: id })
  return id
}

const jsonHeaders = (s: QuickAskServer) => ({ Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json', Accept: 'application/json' })
const settled = (s: AbortSignal) => new Promise<void>((r) => (s.aborted ? r() : s.addEventListener('abort', () => r(), { once: true })))

/** one try in one chat; `mayMove` = a gone / busy chat may be swapped for a new one */
async function attempt(a: QuickAskTurn, id: string, note: string, mayMove: boolean): Promise<Attempt> {
  const { server: info, signal, push } = a
  const f = a.fetch ?? globalThis.fetch
  // this try's own stop, so a chat we move away from is let go without ending the ask
  const mine = new AbortController()
  const onOuter = () => mine.abort()
  signal.addEventListener('abort', onOuter, { once: true })
  const ended = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    // subscribe first so early deltas are not missed
    const ev = await f(`${info.url}/api/sessions/${id}/events`, { headers: { Authorization: `Bearer ${info.token}`, Accept: 'text/event-stream' }, signal: mine.signal })
    if (ev.status === 404 && mayMove) return { kind: 'gone' }
    if (!ev.ok || !ev.body) {
      push({ phase: 'error', text: a.words.failed })
      return { kind: 'end', sent: false }
    }
    const rd = (reader = ev.body.getReader())
    const dec = new TextDecoder()
    const carry = { buf: '' }
    let reply = ''
    let hello: (busy: boolean) => void = () => {}
    const greeted = new Promise<boolean>((r) => (hello = r))
    // nothing is shown before the server's hello: a busy chat replays its running turn, which is not this answer
    let open = false
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await rd.read()
          if (done || mine.signal.aborted || ended.signal.aborted) break
          readSseLines(dec.decode(value, { stream: true }), carry, (data) => {
            if (!data || data === '[DONE]' || ended.signal.aborted) return
            let e: { type?: string; text?: string; message?: string; busy?: boolean }
            try {
              e = JSON.parse(data)
            } catch {
              return /* ignore partial JSON */
            }
            if (e.type === 'hello') return void ((open = !e.busy), hello(!!e.busy))
            if (!open) return
            if (e.type === 'message.delta' && typeof e.text === 'string') {
              reply += e.text
              push({ phase: 'delta', text: reply, sessionId: id })
            } else if (e.type === 'message.done' && typeof e.text === 'string') {
              reply = e.text || reply
              push({ phase: 'delta', text: reply, sessionId: id })
            } else if (e.type === 'permission.request') {
              push({ phase: 'approval', sessionId: id })
            } else if (e.type === 'done' || e.type === 'turn.done') {
              push({ phase: 'done', text: note, sessionId: id })
              ended.abort()
            } else if (e.type === 'error') {
              push({ phase: 'error', text: typeof e.message === 'string' ? e.message : a.words.failed })
              ended.abort()
            }
          })
        }
      } catch {
        // AbortError when mine.abort() or reader.cancel() closes the SSE stream
      } finally {
        hello(false)
      }
    })()
    const busy = await Promise.race([greeted, settled(mine.signal).then(() => false)])
    if (signal.aborted) throw new Error('aborted')
    if (busy && mayMove) return { kind: 'busy' }
    const sent = await f(`${info.url}/api/sessions/${id}/messages`, { method: 'POST', headers: jsonHeaders(info), body: JSON.stringify({ text: a.text }), signal: mine.signal })
    if (mayMove && (sent.status === 404 || sent.status === 409)) return { kind: sent.status === 404 ? 'gone' : 'busy' }
    if (!sent.ok) {
      const err = (await sent.json().catch(() => ({}))) as { error?: string }
      push({ phase: 'error', text: err.error || a.words.failed })
      return { kind: 'end', sent: false }
    }
    a.onSent?.()
    if (note) push({ phase: 'status', text: note, sessionId: id })
    await Promise.race([pump, settled(mine.signal), settled(ended.signal)])
    if (signal.aborted) return { kind: 'end', sent: true }
    if (!ended.signal.aborted) push({ phase: 'done', text: note, sessionId: id })
    return { kind: 'end', sent: true }
  } finally {
    signal.removeEventListener('abort', onOuter)
    ended.abort()
    mine.abort()
    try {
      void reader?.cancel().catch(() => {})
    } catch {}
  }
}
