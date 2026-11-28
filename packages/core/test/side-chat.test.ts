import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import {
  checkSideChat,
  ScriptedMockModel,
  SIDE_CHAT_LIMITS,
  SIDE_CHAT_SYSTEM_PROMPT,
  sideChatMessages,
  sideChatReference,
  streamSideChat,
  type SideChatEvent,
} from '../src'

const chat: ModelMessage[] = [
  { role: 'user', content: 'Round the cart total to cents' },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Reading the cart first.' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'Read', input: { file_path: 'src/cart.js' } },
    ],
  },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'Read', output: { type: 'text', value: 'export function total(items) {}' } }] },
  { role: 'user', content: 'Also add a test' },
]

async function run(gen: AsyncGenerator<SideChatEvent, { text: string; aborted: boolean }>) {
  const events: SideChatEvent[] = []
  for (;;) {
    const r = await gen.next()
    if (r.done) return { events, result: r.value }
    events.push(r.value)
  }
}

describe('side chat (BL-114)', () => {
  it('checks the question and history', () => {
    expect(checkSideChat({ question: '  ' })).toBe('empty')
    expect(checkSideChat({})).toBe('empty')
    expect(checkSideChat(null)).toBe('empty')
    expect(checkSideChat({ question: 'x'.repeat(SIDE_CHAT_LIMITS.question + 1) })).toBe('too_long')
    expect(checkSideChat({ question: 'ok', history: 'nope' })).toBe('bad_history')
    expect(checkSideChat({ question: 'ok', history: [{ role: 'system', text: 'x' }] })).toBe('bad_history')
    expect(checkSideChat({ question: 'ok', history: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }] })).toBeUndefined()
  })

  it('builds a reference block with the transcript, state and todos', () => {
    const ref = sideChatReference({ messages: chat, running: true, title: 'Cart', cwd: '/tmp/shop', todos: [{ content: 'Round', status: 'completed' }, { content: 'Test', status: 'in_progress' }] })
    expect(ref).toContain('[user] Round the cart total to cents')
    expect(ref).toContain('[tool call] Read')
    expect(ref).toContain('[tool result] Read: export function total')
    expect(ref).toContain('working right now')
    expect(ref).toContain('Chat title: Cart')
    expect(ref).toContain('- [x] Round')
    expect(ref).toContain('- [~] Test')
    expect(sideChatReference({ messages: [] })).toContain('(the chat is empty so far)')
    expect(sideChatReference({ messages: [] })).toContain('Agent state: idle')
  })

  it('keeps the recent end of a long transcript', () => {
    const long: ModelMessage[] = Array.from({ length: 400 }, (_, i) => ({ role: 'user' as const, content: `message ${i} ` + 'x'.repeat(200) }))
    const ref = sideChatReference({ messages: long, maxChars: 5000 })
    expect(ref.length).toBeLessThan(5600)
    expect(ref).toContain('message 399')
    expect(ref).toContain('elided')
  })

  it('alternates turns: reference, earlier side turns, then the question', () => {
    const msgs = sideChatMessages({ messages: chat }, { question: ' what file? ', history: [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }] })
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user'])
    expect(msgs[msgs.length - 1].content).toBe('what file?')
    // a history that ends on a user turn (an earlier answer failed) folds into the question
    const odd = sideChatMessages({ messages: chat }, { question: 'again', history: [{ role: 'user', text: 'q1' }] })
    expect(odd.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(odd[2].content).toBe('q1\n\nagain')
    // history is capped
    const many = Array.from({ length: 60 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `t${i}` }))
    const capped = sideChatMessages({ messages: chat }, { question: 'q', history: many })
    expect(capped.length).toBe(2 + SIDE_CHAT_LIMITS.history + 1)
    expect(JSON.stringify(capped)).not.toContain('"t39"')
  })

  it('streams an answer from the model without tools and reports usage', async () => {
    const model = new ScriptedMockModel(undefined)
    const { events, result } = await run(streamSideChat(model, { messages: chat, running: true }, { question: 'Which file did it read?' }))
    expect(result.aborted).toBe(false)
    expect(result.text).toContain('Side answer to "Which file did it read?"')
    expect(result.text).toContain('2 user messages')
    expect(result.text).toContain('latest "Also add a test"')
    expect(events.filter((e) => e.type === 'delta').map((e) => (e as any).text).join('')).toBe(result.text)
    expect(events.some((e) => e.type === 'usage')).toBe(true)
    const call = model.calls[0]
    expect(call.tools ?? []).toHaveLength(0)
    const sys = call.prompt.find((m) => m.role === 'system')
    expect(sys?.content).toBe(SIDE_CHAT_SYSTEM_PROMPT)
  })

  it('uses scripted side replies and counts earlier side questions', async () => {
    const model = new ScriptedMockModel({ turns: [], sideChat: [{ match: 'tests', text: 'No tests ran yet.' }] })
    expect((await run(streamSideChat(model, { messages: chat }, { question: 'did tests run?' }))).result.text).toBe('No tests ran yet.')
    const r = await run(streamSideChat(model, { messages: chat }, { question: 'other', history: [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }] }))
    expect(r.result.text).toContain('(1 earlier side question)')
    const one = new ScriptedMockModel({ turns: [], sideChat: 'Always this.' })
    expect((await run(streamSideChat(one, { messages: [] }, { question: 'x' }))).result.text).toBe('Always this.')
  })

  it('rejects bad input before calling the model, and stops quietly on abort', async () => {
    const model = new ScriptedMockModel(undefined)
    await expect(run(streamSideChat(model, { messages: chat }, { question: '' }))).rejects.toThrow('Type a question first.')
    expect(model.calls).toHaveLength(0)
    const slow = new ScriptedMockModel({ turns: [], sideChat: 'word '.repeat(200) }, { chunkDelayMs: 5 })
    const ac = new AbortController()
    const gen = streamSideChat(slow, { messages: chat }, { question: 'long?' }, { signal: ac.signal })
    const first = await gen.next()
    expect(first.done).toBe(false)
    ac.abort()
    let r = await gen.next()
    while (!r.done) r = await gen.next()
    expect(r.value.aborted).toBe(true)
  })

  it('does not touch the conversation it reads', async () => {
    const copy = structuredClone(chat)
    await run(streamSideChat(new ScriptedMockModel(undefined), { messages: chat }, { question: 'q' }))
    expect(chat).toEqual(copy)
  })
})
