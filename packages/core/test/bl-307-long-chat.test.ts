// BL-307: long-conversation latency — fast token estimates, incremental compaction anchor, SQLite get cache
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import {
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateTokens,
  goalAnchor,
  safeCompactionIndex,
  summaryMessage,
  type CompactionRecord,
} from '../src/context/compact'
import { SqliteSessionStore } from '../src/session/sqlite'

const big = ('x'.repeat(20_000) + '\n').repeat(10) // ~200 KB ASCII

function bigHistory(n: number): ModelMessage[] {
  const out: ModelMessage[] = []
  for (let i = 0; out.length < n; i++) {
    out.push({ role: 'user', content: `request ${i}` })
    if (i % 3 === 0) {
      out.push({
        role: 'assistant',
        content: [
          { type: 'text', text: `writing ${i}` },
          { type: 'tool-call', toolCallId: `c${i}`, toolName: 'Write', input: { file_path: `f${i}.ts`, content: big } },
        ],
      })
      out.push({
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: `c${i}`, toolName: 'Write', output: { type: 'text', value: `wrote ${big.length}` } }],
      })
    }
    out.push({ role: 'assistant', content: `done ${i}` })
  }
  return out.slice(0, n)
}

describe('BL-307 estimateTokens fast path', () => {
  it('matches the old exact scan for small ASCII and CJK', () => {
    expect(estimateTokens('abcd'.repeat(10))).toBe(10)
    expect(estimateTokens('修复测试')).toBe(4)
    expect(estimateTokens('')).toBe(0)
  })

  it('length/4 for large pure ASCII (same number as a full walk)', () => {
    const t = 'a'.repeat(100_000)
    expect(estimateTokens(t)).toBe(Math.ceil(t.length / 4))
  })

  it('still counts CJK as ~1 token each on large mixed text', () => {
    const t = '中'.repeat(2_000) + 'ab'.repeat(1_000)
    // sample will see wide chars → full scan
    expect(estimateTokens(t)).toBe(2_000 + Math.ceil(2_000 / 4))
  })

  it('estimates a huge Write tool-call without building a multi-MB string', () => {
    const m: ModelMessage = {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'Write', input: { file_path: 'a.ts', content: big } }],
    }
    const n = estimateMessageTokens(m)
    // ~ content/4 plus a little framing
    expect(n).toBeGreaterThan(big.length / 4 - 10)
    expect(n).toBeLessThan(big.length / 4 + 100)
  })

  it('200 big Write calls stay under 30 ms on this box', () => {
    const msgs = bigHistory(200)
    const t0 = performance.now()
    const n = estimateMessagesTokens(msgs)
    const ms = performance.now() - t0
    expect(n).toBeGreaterThan(10_000)
    expect(ms).toBeLessThan(30)
  })
})

describe('BL-307 incremental compaction anchor', () => {
  it('goalAnchor with a previous anchor only needs the new slice', () => {
    const early: ModelMessage[] = [
      { role: 'user', content: 'Fix login' },
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: '1', toolName: 'Edit', input: { file_path: 'src/auth.ts' } }],
      },
    ]
    const later: ModelMessage[] = [
      { role: 'user', content: 'and changelog' },
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: '2', toolName: 'Write', input: { file_path: 'CHANGELOG.md' } }],
      },
    ]
    const prev = goalAnchor(early)
    const next = goalAnchor(later, prev)
    expect(next.firstRequest).toBe('Fix login')
    expect(next.latestRequest).toBe('and changelog')
    expect(next.files).toEqual(['src/auth.ts', 'CHANGELOG.md'])
  })

  it('CompactionRecord.anchor round-trips through summaryMessage', () => {
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'Build the feature' },
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: '1', toolName: 'Write', input: { file_path: 'src/a.ts' } },
          {
            type: 'tool-call',
            toolCallId: '2',
            toolName: 'TodoWrite',
            input: { todos: [{ content: 'ship', status: 'pending' }] },
          },
        ],
      },
    ]
    const anchor = goalAnchor(msgs)
    const msg = summaryMessage('did a lot', anchor)
    const rec: CompactionRecord = {
      index: msgs.length,
      summary: 'did a lot',
      message: msg.content as string,
      reason: 'manual',
      beforeTokens: 100,
      afterTokens: 20,
      at: new Date().toISOString(),
      anchor,
    }
    expect(rec.anchor?.files).toEqual(['src/a.ts'])
    expect(rec.message).toContain('Build the feature')
    expect(safeCompactionIndex(msgs, rec.index)).toBe(msgs.length)
  })
})

describe('BL-307 SqliteSessionStore write-through cache', () => {
  it('second get is much faster than the cold parse on a big chat', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl307-cache-'))
    const file = path.join(dir, 's.db')
    const st = new SqliteSessionStore(file)
    st.create({ id: 's', cwd: dir, model: 'mock', createdAt: new Date().toISOString() })
    const msgs = bigHistory(120)
    st.append('s', ...msgs)
    // force a cold read in a fresh store instance
    const cold = new SqliteSessionStore(file)
    const t0 = performance.now()
    const a = cold.get('s')!
    const coldMs = performance.now() - t0
    const t1 = performance.now()
    const b = cold.get('s')!
    const warmMs = performance.now() - t1
    expect(a.messages).toHaveLength(120)
    expect(b.messages).toBe(a.messages) // same cached array
    expect(warmMs).toBeLessThan(5)
    expect(warmMs).toBeLessThan(coldMs / 5)
    // append updates the cache in place
    cold.append('s', { role: 'user', content: 'one more' })
    expect(cold.get('s')!.messages).toHaveLength(121)
    expect(cold.get('s')!.messages[120]).toMatchObject({ role: 'user', content: 'one more' })
    // truncate + delete
    cold.truncate('s', 10)
    expect(cold.get('s')!.messages).toHaveLength(10)
    expect(cold.delete('s')).toBe(true)
    expect(cold.get('s')).toBeUndefined()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('updateMeta patches the cached meta', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl307-meta-'))
    const file = path.join(dir, 's.db')
    const st = new SqliteSessionStore(file)
    st.create({ id: 's', cwd: dir, model: 'mock', createdAt: new Date().toISOString() })
    st.get('s')
    st.updateMeta('s', { title: 'hello' })
    expect(st.get('s')!.meta.title).toBe('hello')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
