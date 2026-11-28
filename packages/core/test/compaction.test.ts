import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { ModelMessage } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  contextMessages,
  contextWindowFor,
  createSession,
  estimateTokens,
  goalAnchor,
  loadSettings,
  MemorySessionStore,
  renderTranscript,
  safeCompactionIndex,
  ScriptedMockModel,
  SqliteSessionStore,
  type AgentEvent,
  type MockScript,
} from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-compact-'))
  // ~20 KB file: one Read of it pushes a small test window over the threshold
  fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 400 }, (_, i) => `line ${i} ` + 'x'.repeat(40)).join('\n'))
})

async function drain(gen: AsyncGenerator<AgentEvent, any>) {
  const events: AgentEvent[] = []
  for await (const e of gen) events.push(e)
  return events
}

const textOf = (m: { role: string; content: any }) =>
  typeof m.content === 'string' ? m.content : m.content.map((p: any) => (p.type === 'text' ? p.text : '')).join('')
const streamCalls = (m: ScriptedMockModel) => m.calls.filter((c) => !textOf(c.prompt[0] as any).startsWith('You are compacting'))

describe('compaction helpers', () => {
  it('estimates tokens for ASCII and CJK text', () => {
    expect(estimateTokens('abcd'.repeat(10))).toBe(10)
    expect(estimateTokens('修复测试')).toBe(4)
  })

  it('knows context windows and honours overrides', () => {
    expect(contextWindowFor('anthropic/claude-sonnet-4-5')).toBe(200_000)
    expect(contextWindowFor('openai/gpt-6.1-sol')).toBe(400_000)
    expect(contextWindowFor('openai/gpt-6-luna')).toBe(400_000)
    expect(contextWindowFor('openai/gpt-5')).toBe(400_000)
    expect(contextWindowFor('deepseek/deepseek-flash')).toBe(128_000)
    expect(contextWindowFor('mock/scripted')).toBe(128_000)
    expect(contextWindowFor('mock/scripted', 5000)).toBe(5000)
  })

  it('anchors the original goal, latest request, open todos and touched files', () => {
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'Fix the login bug' },
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: '1', toolName: 'Edit', input: { file_path: 'src/auth.ts' } },
          { type: 'tool-call', toolCallId: '2', toolName: 'Write', input: { file_path: 'test/auth.test.ts' } },
          { type: 'tool-call', toolCallId: '3', toolName: 'Read', input: { file_path: 'README.md' } },
          {
            type: 'tool-call',
            toolCallId: '4',
            toolName: 'TodoWrite',
            input: { todos: [{ content: 'write test', status: 'completed' }, { content: 'run suite', status: 'pending' }] },
          },
        ],
      },
      { role: 'user', content: 'also update the changelog' },
    ]
    const a = goalAnchor(msgs)
    expect(a.firstRequest).toBe('Fix the login bug')
    expect(a.latestRequest).toBe('also update the changelog')
    expect(a.files).toEqual(['src/auth.ts', 'test/auth.test.ts'])
    expect(a.todos).toEqual([{ content: 'run suite', status: 'pending' }])
  })

  it('elides the middle of a transcript that is over budget', () => {
    const msgs: ModelMessage[] = Array.from({ length: 200 }, (_, i) => ({ role: 'user' as const, content: `message ${i} ` + 'y'.repeat(100) }))
    const t = renderTranscript(msgs, 4000)
    expect(t.length).toBeLessThan(4200)
    expect(t).toContain('message 0 ')
    expect(t).toContain('message 199 ')
    expect(t).toContain('elided')
  })

  it('reads compaction settings from settings files', () => {
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ compaction: { threshold: 0.6, contextWindow: 64000 } }))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.local.json'), JSON.stringify({ compaction: { auto: false } }))
    expect(loadSettings(dir, dir).compaction).toEqual({ threshold: 0.6, contextWindow: 64000, auto: false })
  })

  it('merges stream and loopGuard settings; loopGuard false wins (BL-030)', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-set-home-'))
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ stream: { maxRetries: 2, chunkTimeoutMs: 60000 }, loopGuard: { stopAt: 8 } }))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ stream: { maxRetries: 6 }, loopGuard: { warnAt: 4 } }))
    expect(loadSettings(dir, home)).toMatchObject({ stream: { maxRetries: 6, chunkTimeoutMs: 60000 }, loopGuard: { warnAt: 4, stopAt: 8 } })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.local.json'), JSON.stringify({ loopGuard: false }))
    expect(loadSettings(dir, home).loopGuard).toBe(false)
  })
})

describe('compaction tool-call/result pairing (audit 2026-11-05)', () => {
  const assistantCalls = {
    role: 'assistant' as const,
    content: [
      { type: 'tool-call' as const, toolCallId: 'c1', toolName: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool-call' as const, toolCallId: 'c2', toolName: 'Bash', input: { command: 'ls' } },
    ],
  }
  const tool1 = { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'Read', output: { type: 'text' as const, value: 'ok1' } }] }
  const tool2 = { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c2', toolName: 'Bash', output: { type: 'text' as const, value: 'ok2' } }] }
  const user = { role: 'user' as const, content: 'next' }

  it('safeCompactionIndex pulls the cut back onto the assistant when it would start on tool results', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, assistantCalls, tool1, tool2, user]
    expect(safeCompactionIndex(msgs, 2)).toBe(1) // was on tool1 → assistant
    expect(safeCompactionIndex(msgs, 3)).toBe(1) // was on tool2 → assistant
    expect(safeCompactionIndex(msgs, 4)).toBe(4) // user is fine
    expect(safeCompactionIndex(msgs, 1)).toBe(1)
  })

  it('contextMessages never starts kept context with orphan tool results', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, assistantCalls, tool1, tool2, user]
    // a stale record that cut mid-pair: pull so kept context starts on the assistant, not tool1
    const bad = [{ index: 2, summary: 's', message: 'SUMMARY', reason: 'manual' as const, beforeTokens: 1, afterTokens: 1, at: 't' }]
    const ctx = contextMessages(msgs, bad)
    expect(ctx[0]).toMatchObject({ role: 'user', content: 'SUMMARY' })
    expect(ctx[1]?.role).toBe('assistant')
    expect(ctx.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user'])
  })

  it('when the assistant is gone, orphan leading tool results are skipped', () => {
    const msgs: ModelMessage[] = [tool1, tool2, user]
    expect(safeCompactionIndex(msgs, 0)).toBe(2)
    const ctx = contextMessages(msgs, [{ index: 0, summary: 's', message: 'SUMMARY', reason: 'auto', beforeTokens: 1, afterTokens: 1, at: 't' }])
    expect(ctx.map((m) => m.role)).toEqual(['user', 'user'])
    expect(ctx[1]).toMatchObject({ content: 'next' })
  })
})

describe('auto compaction in the agent loop', () => {
  const script: MockScript = {
    summary: 'Read big.txt; it has 400 lines. Next: count them.',
    turns: [[{ text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'big.txt' } }] }, { text: 'never reached' }]],
    afterCompaction: [[{ text: 'It has 400 lines.' }]],
  }

  it('compacts mid-turn when the context crosses the threshold and continues the task', async () => {
    const model = new ScriptedMockModel(script)
    const store = new MemorySessionStore()
    const s = createSession({ model, cwd: dir, store, skillDirs: [], systemPrompt: 'You are a test agent.', compaction: { contextWindow: 8000, threshold: 0.5 } })
    const events = await drain(s.send('How many lines does big.txt have?'))
    const types = events.map((e) => e.type)
    expect(types).toContain('context.compacting')
    const done = events.find((e) => e.type === 'context.compacted') as Extract<AgentEvent, { type: 'context.compacted' }>
    expect(done.reason).toBe('auto')
    expect(done.beforeTokens).toBeGreaterThanOrEqual(4000)
    expect(done.afterTokens).toBeLessThan(done.beforeTokens / 4)
    expect(done.summary).toBe(script.summary)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['Reading.', 'It has 400 lines.'])

    // the model's next call saw only the summary (with the verbatim goal), not the 20 KB tool result
    const next = streamCalls(model).at(-1)!
    const promptText = JSON.stringify(next.prompt)
    expect(promptText).toContain('<context-summary>')
    expect(promptText).toContain('Original request: How many lines does big.txt have?')
    expect(promptText).not.toContain('line 399')

    // the stored transcript keeps everything; the record says where the summary applies
    const stored = store.get(s.id)!
    expect(stored.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(stored.meta.compactions).toHaveLength(1)
    expect(stored.meta.compactions![0].index).toBe(3)
    expect(s.contextMessages()[0].role).toBe('user')
    expect(s.contextMessages()).toHaveLength(2)
    expect(s.contextUsage().tokens).toBeLessThan(4000)
  })

  it('emits context.usage after each model call', async () => {
    const model = new ScriptedMockModel([{ text: 'hi' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], systemPrompt: 'x', compaction: { contextWindow: 10_000 } })
    const events = await drain(s.send('hello'))
    const u = events.find((e) => e.type === 'context.usage') as any
    expect(u.window).toBe(10_000)
    expect(u.threshold).toBe(0.8)
    expect(u.tokens).toBeGreaterThan(0)
  })

  it('does not compact when auto is off', async () => {
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [], systemPrompt: 'x', compaction: { contextWindow: 8000, threshold: 0.5, auto: false } })
    const events = await drain(s.send('count lines'))
    expect(events.some((e) => e.type.startsWith('context.compact'))).toBe(false)
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['Reading.', 'never reached'])
  })

  it('reports a failed summary once and carries on without compacting', async () => {
    class NoSummary extends ScriptedMockModel {
      override async doGenerate(_o: LanguageModelV4CallOptions): Promise<any> {
        throw new Error('summary model unavailable')
      }
    }
    const model = new NoSummary({ turns: [[{ toolCalls: [{ name: 'Read', input: { file_path: 'big.txt' } }] }, { toolCalls: [{ name: 'Glob', input: { pattern: '*.txt' } }] }, { text: 'ok' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], systemPrompt: 'x', compaction: { contextWindow: 8000, threshold: 0.5 } })
    const events = await drain(s.send('go'))
    const failed = events.filter((e) => e.type === 'context.compact_failed') as any[]
    expect(failed).toHaveLength(1)
    expect(failed[0].message).toContain('summary model unavailable')
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('extracts upstream JSON / HTML details and redacts secrets when compaction throws generic SDK error', async () => {
    const secret = 'sk-proj-1234567890abcdefghijklmnop'
    class RelayErrorSummary extends ScriptedMockModel {
      override async doGenerate(_o: LanguageModelV4CallOptions): Promise<any> {
        throw Object.assign(new Error('Failed to process error response'), {
          statusCode: 400,
          responseHeaders: { 'content-type': 'application/json' },
          responseBody: JSON.stringify({ code: 'insufficient_quota', message: `Balance exhausted for ${secret}` }),
        })
      }
    }
    const s1 = createSession({ model: new RelayErrorSummary([{ text: 'a' }, { text: 'b' }]), cwd: dir, skillDirs: [], systemPrompt: 'x' })
    await drain(s1.send('turn 1'))
    await drain(s1.send('turn 2'))
    const ev1 = await drain(s1.compact())
    const f1 = ev1.find((e) => e.type === 'context.compact_failed') as any
    expect(f1.message).toContain('Balance exhausted for [REDACTED]')
    expect(f1.message).not.toContain(secret)
    expect(f1.message).not.toContain('Failed to process error response')

    class HtmlErrorSummary extends ScriptedMockModel {
      override async doGenerate(_o: LanguageModelV4CallOptions): Promise<any> {
        throw Object.assign(new Error('Failed to process error response'), {
          statusCode: 404,
          responseHeaders: { 'content-type': 'text/html' },
          responseBody: '<!DOCTYPE html><html><body>404 Not Found</body></html>',
        })
      }
    }
    const s2 = createSession({ model: new HtmlErrorSummary([{ text: 'a' }, { text: 'b' }]), cwd: dir, skillDirs: [], systemPrompt: 'x' })
    await drain(s2.send('turn 1'))
    await drain(s2.send('turn 2'))
    const ev2 = await drain(s2.compact())
    const f2 = ev2.find((e) => e.type === 'context.compact_failed') as any
    expect(f2.message).toBe('HTTP 404 (HTML page instead of JSON API — check /v1 in Base URL)')
  })
})

describe('manual compaction', () => {
  it('summarizes earlier turns, persists across reopen, and the next turn sees summary + new message', async () => {
    const file = path.join(dir, 'sessions.db')
    const script: MockScript = {
      summary: 'User asked about apples and pears.',
      turns: [[{ text: 'Apples are red.' }], [{ text: 'Pears are green.' }]],
      afterCompaction: [[], [{ text: 'Bananas are yellow.' }]],
    }
    const model = new ScriptedMockModel(script)
    const store = new SqliteSessionStore(file)
    const s = createSession({ model, cwd: dir, store, skillDirs: [], systemPrompt: 'x' })
    await drain(s.send('apples?'))
    await drain(s.send('pears?'))
    const ev = await drain(s.compact({ instructions: 'focus on fruit' }))
    const compacted = ev.find((e) => e.type === 'context.compacted') as any
    expect(compacted).toMatchObject({ reason: 'manual', messagesCompacted: 4, index: 4, summary: 'User asked about apples and pears.' })
    expect(ev.map((e) => e.type)).toEqual(['context.compacting', 'usage', 'context.compacted', 'context.usage'])
    const summaryCall = model.calls.at(-1)!
    expect(JSON.stringify(summaryCall.prompt)).toContain('focus on fruit')
    expect(JSON.stringify(summaryCall.prompt)).toContain('[assistant] Pears are green.')
    store.close()

    // reopen from disk: the compaction record survives
    const store2 = new SqliteSessionStore(file)
    const s2 = createSession({ model, cwd: dir, store: store2, sessionId: s.id, skillDirs: [], systemPrompt: 'x' })
    expect(s2.messages()).toHaveLength(4)
    expect(s2.contextMessages()).toHaveLength(1)
    expect(textOf(s2.contextMessages()[0])).toContain('User asked about apples and pears.')
    expect(textOf(s2.contextMessages()[0])).toContain('Original request: apples?')
    expect(textOf(s2.contextMessages()[0])).toContain('Latest request: pears?')
    const events = await drain(s2.send('bananas?'))
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['Bananas are yellow.'])
    const last = model.calls.at(-1)!.prompt.filter((m) => m.role !== 'system')
    expect(last.map((m) => m.role)).toEqual(['user', 'user'])
    expect(contextMessages(s2.messages(), store2.get(s.id)!.meta.compactions)).toHaveLength(3)
    store2.close()
  })

  it('refuses when there is nothing to compact or a turn is running', async () => {
    const model = new ScriptedMockModel([{ text: 'hi' }], { chunkDelayMs: 5 })
    const s = createSession({ model, cwd: dir, skillDirs: [], systemPrompt: 'x' })
    const empty = await drain(s.compact())
    expect(empty).toEqual([{ type: 'context.compact_failed', reason: 'manual', message: 'Nothing to compact yet.' }])
    const it = s.send('hello')
    await it.next()
    expect(s.busy).toBe(true)
    const busy = await drain(s.compact())
    expect((busy[0] as any).message).toMatch(/running turn/)
    for await (const _ of it);
    expect(s.busy).toBe(false)
  })
})
