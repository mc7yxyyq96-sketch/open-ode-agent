import { describe, expect, it } from 'vitest'
import { AgentClient, applyEvent, bindSessionStream, createSessionViewStore, emptyState, sessionStreamCurrent, type ChatState } from '../src'

const delta = (text: string, seq: number) => ({ type: 'message.delta' as const, text, seq })
const start = (text: string, seq: number) => ({ type: 'turn.start' as const, text, seq })
const done = (seq: number) => ({ type: 'done' as const, reason: 'stop' as const, seq })

function assistantText(st: ChatState): string {
  return st.items
    .filter((i) => i.kind === 'assistant')
    .map((i) => (i.kind === 'assistant' ? i.text : ''))
    .join('')
}

describe('session stream binding (stream leak)', () => {
  it('drops events after the view switches to another session', () => {
    let gen = 1
    let viewId: string | undefined = 'A'
    let state = emptyState()
    const onA = bindSessionStream({
      sessionId: 'A',
      generation: 1,
      getGeneration: () => gen,
      getViewId: () => viewId,
      onEvent: (e) => {
        state = applyEvent(state, e)
      },
    })

    onA(start('hi A', 1))
    onA(delta('Hello from A', 2))
    expect(assistantText(state)).toBe('Hello from A')

    // switch to B: bump generation, claim B, reset state
    gen = 2
    viewId = 'B'
    state = emptyState()
    const onB = bindSessionStream({
      sessionId: 'B',
      generation: 2,
      getGeneration: () => gen,
      getViewId: () => viewId,
      onEvent: (e) => {
        state = applyEvent(state, e)
      },
    })

    // late events from A's still-running turn must not appear in B
    onA(delta(' LEAK', 3))
    onA(done(4))
    expect(assistantText(state)).toBe('')
    expect(state.items.some((i) => i.kind === 'assistant' && i.kind === 'assistant' && i.text.includes('LEAK'))).toBe(false)
    expect(state.busy).toBe(false)

    onB(start('hi B', 1))
    onB(delta('Only B', 2))
    expect(assistantText(state)).toBe('Only B')
    expect(assistantText(state)).not.toContain('A')
    expect(assistantText(state)).not.toContain('LEAK')
  })

  it('switching back to a still-running session accepts its live events again', () => {
    const store = createSessionViewStore()
    const a1 = store.open('A')
    store.push('A', start('hi', 1))
    store.push('A', delta('Part one', 2))
    expect(assistantText(store.state)).toBe('Part one')

    store.open('B', emptyState())
    store.push('A', delta(' should not show', 3))
    expect(assistantText(store.state)).toBe('')

    // reopen A while it is still generating: live progress resumes
    store.open('A', { ...emptyState(), busy: true, items: [{ kind: 'user', id: 'u1', text: 'hi' }] })
    store.push('A', delta('Part two', 4))
    expect(assistantText(store.state)).toBe('Part two')
    expect(store.viewId).toBe('A')
    // the B-era listener for A is stale (old generation); only the rebound listener applies
    a1.onEvent(delta(' stale A', 5))
    expect(assistantText(store.state)).toBe('Part two')
  })

  it('a slower open does not overwrite a newer view (stale getSession)', () => {
    let gen = 0
    let viewId: string | undefined
    let state = emptyState()
    const claim = (id: string) => {
      const g = ++gen
      viewId = id
      return g
    }
    const finishOpen = (id: string, g: number, initial: ChatState, label: string) => {
      if (!sessionStreamCurrent({ sessionId: id, generation: g, getGeneration: () => gen, getViewId: () => viewId })) return false
      state = initial
      const onEvent = bindSessionStream({
        sessionId: id,
        generation: g,
        getGeneration: () => gen,
        getViewId: () => viewId,
        onEvent: (e) => {
          state = applyEvent(state, e)
        },
      })
      onEvent(start(label, 1))
      onEvent(delta(label, 2))
      return true
    }

    const gB = claim('B')
    const gC = claim('C')
    // B's getSession returns after C is already open
    expect(finishOpen('B', gB, emptyState(), 'from B')).toBe(false)
    expect(finishOpen('C', gC, emptyState(), 'from C')).toBe(true)
    expect(assistantText(state)).toBe('from C')
    expect(assistantText(state)).not.toContain('B')
  })
})

describe('AgentClient.subscribe close (stream leak)', () => {
  it('does not deliver events parsed after close()', async () => {
    let send!: (chunk: string) => void
    let end!: () => void
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const enc = new TextEncoder()
        send = (chunk) => c.enqueue(enc.encode(chunk))
        end = () => c.close()
      },
    })
    const fetchImpl: typeof fetch = async () =>
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) as any

    const c = new AgentClient('http://local', 'tok', fetchImpl)
    const got: string[] = []
    const sub = c.subscribe('sess-a', (e: any) => {
      if (e.type === 'message.delta') got.push(e.text)
    })

    // first event delivered
    send('data: {"type":"message.delta","text":"one","seq":1}\n\n')
    await new Promise((r) => setTimeout(r, 20))
    expect(got).toEqual(['one'])

    sub.close()
    // a chunk that arrives / is pushed after close must be ignored
    send('data: {"type":"message.delta","text":"two-leak","seq":2}\n\n')
    await new Promise((r) => setTimeout(r, 20))
    end()
    await sub.done.catch(() => {})
    expect(got).toEqual(['one'])
    expect(got).not.toContain('two-leak')
  })
})
