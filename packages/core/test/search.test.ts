import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  buildSnippet,
  deepLinkFromArgv,
  ftsExpression,
  MemorySessionStore,
  parseDeepLink,
  parseSearchQuery,
  sessionLink,
  SqliteSessionStore,
  type SessionStore,
} from '../src'

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))
const user = (text: string) => ({ role: 'user', content: text }) as any
const agent = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] }) as any
const tool = (out: string) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 't', toolName: 'Bash', output: { type: 'text', value: out } }] }) as any

describe('search query + snippets (BL-096c)', () => {
  it('parses words, "quoted phrases" and -exclusions', () => {
    expect(parseSearchQuery('  retry "rate limit"  -flaky -"fake timers" ')).toEqual({ terms: ['retry', 'rate limit'], exclude: ['flaky', 'fake timers'] })
    expect(parseSearchQuery('-only')).toEqual({ terms: [], exclude: ['only'] })
    expect(parseSearchQuery('"unclosed phrase')).toEqual({ terms: ['unclosed phrase'], exclude: [] })
    expect(parseSearchQuery('')).toEqual({ terms: [], exclude: [] })
  })

  it('builds a safe FTS5 expression (every term quoted, quotes doubled)', () => {
    expect(ftsExpression(['retry', 'say "hi"'])).toBe('"retry" AND "say ""hi"""')
    expect(ftsExpression([])).toBeUndefined()
  })

  it('snippets keep the hit near the start and re-base ranges', () => {
    const long = 'word '.repeat(60) + 'the RETRY budget is here ' + 'tail '.repeat(60)
    const s = buildSnippet(long, ['retry', 'budget'])!
    expect(s.text.startsWith('…')).toBe(true)
    expect(s.text.endsWith('…')).toBe(true)
    const marked = s.ranges.map(([a, b]) => s.text.slice(a, b))
    expect(marked).toEqual(['RETRY', 'budget'])
    expect(s.ranges[0]![0]).toBeLessThan(30)
    expect(buildSnippet('nothing here', ['zzz'])).toBeUndefined()
    // whitespace collapsed, CJK handled
    const c = buildSnippet('修复\n\n购物车折扣计算', ['折扣'])!
    expect(c.text).toBe('修复 购物车折扣计算')
    expect(c.text.slice(...c.ranges[0]!)).toBe('折扣')
  })

  it('agent:// links round-trip and reject junk', () => {
    const l = sessionLink('abc_123-x', { index: 7, q: 'retry "rate limit"' })
    expect(l.startsWith('agent://session/abc_123-x?')).toBe(true)
    expect(parseDeepLink(l)).toEqual({ kind: 'session', id: 'abc_123-x', index: 7, q: 'retry "rate limit"' })
    expect(parseDeepLink('agent://session/abc')).toEqual({ kind: 'session', id: 'abc' })
    // URL normalisation may fold dot segments, but an id can never carry path characters
    expect(parseDeepLink('agent://session/../../etc')?.id ?? '').not.toMatch(/[./\\]/)
    expect(parseDeepLink('agent://session/a%20b')).toBeUndefined()
    expect(parseDeepLink('https://session/abc')).toBeUndefined()
    expect(parseDeepLink('agent://other/abc')).toBeUndefined()
    expect(parseDeepLink('agent://session/abc?m=-1')).toEqual({ kind: 'session', id: 'abc' })
    expect(parseDeepLink('agent://session/abc?q=' + 'x'.repeat(500))!.q).toHaveLength(200)
    expect(parseDeepLink('not a url')).toBeUndefined()
    expect(deepLinkFromArgv(['/usr/bin/electron', '.', '--flag', 'agent://session/zz?m=2'])).toBe('agent://session/zz?m=2')
    expect(deepLinkFromArgv(['electron', 'agent://nope'])).toBeUndefined()
  })
})

function seed(st: SessionStore) {
  st.create({ id: 'retry', cwd: '/proj/http', model: 'mock/m', createdAt: '2026-01-01T00:00:00.000Z', title: 'Harden the HTTP retry policy' })
  st.append('retry', user('What should the limit be?'), agent('Use a retry budget: at most 10% of requests.'), user('ok, ship it'), tool('FAIL test/http.test.ts\nError: read ECONNRESET'), agent('Added RetryBudget; the retry budget is on.'))
  st.create({ id: 'flaky', cwd: '/proj/http', model: 'mock/m', createdAt: '2026-01-02T00:00:00.000Z', title: 'Fix flaky retry test' })
  st.append('flaky', user('the retry test is flaky'), agent('Fake timers fixed it; unrelated to the retry budget.'))
  st.create({ id: 'cart', cwd: '/proj/shop', model: 'mock/m', createdAt: '2026-01-03T00:00:00.000Z', title: '修复购物车折扣计算' })
  st.append('cart', user('折扣计算在满减时出错'), agent('已修复：先计算折扣再满减。'))
}

for (const kind of ['sqlite', 'memory'] as const) {
  describe(`${kind} store search (BL-096c)`, () => {
    const make = () => (kind === 'sqlite' ? new SqliteSessionStore(path.join(tmp('srch-'), 'sessions.db')) : new MemorySessionStore())

    it('ranks, counts matches and points at the best message', () => {
      const st = make()
      seed(st)
      const hits = st.search('retry budget')
      expect(hits.map((h) => h.id).sort()).toEqual(['flaky', 'retry'])
      const r = hits.find((h) => h.id === 'retry')!
      expect(r.matchedIn).toBe('message')
      expect(r.matchCount).toBe(2)
      expect([1, 4]).toContain(r.match!.index)
      expect(r.match!.role).toBe('assistant')
      const marked = r.snippetRanges!.map(([a, b]) => r.snippet!.slice(a, b).toLowerCase())
      expect(marked).toContain('budget')
    })

    it('phrases, exclusions (also on titles), tool output, CJK and short terms', () => {
      const st = make()
      seed(st)
      expect(st.search('"budget is on"').map((h) => h.id)).toEqual(['retry'])
      expect(st.search('"budget retry"').map((h) => h.id)).toEqual([])
      expect(st.search('retry budget -flaky').map((h) => h.id)).toEqual(['retry'])
      // exclusions are per message: "flaky" still has a retry message without "fake timers"
      expect(st.search('retry -"fake timers"').map((h) => h.id).sort()).toEqual(['flaky', 'retry'])
      expect(st.searchSession!('flaky', 'retry -"fake timers"').map((m) => m.index)).toEqual([0])
      const t = st.search('econnreset')
      expect(t.map((h) => h.id)).toEqual(['retry'])
      expect(t[0]!.match).toMatchObject({ index: 3, role: 'tool' })
      expect(st.search('折扣计算').map((h) => h.id)).toEqual(['cart'])
      expect(st.search('满减')[0]).toMatchObject({ id: 'cart', matchCount: 2 })
      // two-letter terms still match (LIKE fallback under the trigram minimum)
      expect(st.search('ok').map((h) => h.id)).toEqual(['retry'])
      // title-only and folder-only hits
      expect(st.search('harden')[0]).toMatchObject({ id: 'retry', matchedIn: 'title', matchCount: 0 })
      expect(st.search('/proj/shop')[0]).toMatchObject({ id: 'cart', matchedIn: 'cwd' })
      // LIKE metacharacters are literal
      expect(st.search('10%').map((h) => h.id)).toEqual(['retry'])
      expect(st.search('%').length).toBe(1)
    })

    it('searchSession returns every match in order with stored indexes', () => {
      const st = make()
      seed(st)
      const m = st.searchSession!('retry', 'retry')
      expect(m.map((x) => x.index)).toEqual([1, 4])
      expect(m.map((x) => x.role)).toEqual(['assistant', 'assistant'])
      expect(st.searchSession!('retry', 'ECONNRESET')).toMatchObject([{ index: 3, role: 'tool' }])
      expect(st.searchSession!('retry', '-retry')).toEqual([])
      expect(st.searchSession!('nope', 'retry')).toEqual([])
    })

    it('stays in sync after delete and truncate', () => {
      const st = make()
      seed(st)
      st.truncate('retry', 2)
      expect(st.searchSession!('retry', 'ECONNRESET')).toEqual([])
      expect(st.search('econnreset')).toEqual([])
      st.delete('cart')
      expect(st.search('折扣计算')).toEqual([])
      st.append('retry', agent('new ECONNRESET note'))
      expect(st.searchSession!('retry', 'econnreset')).toMatchObject([{ index: 2 }])
    })
  })
}

describe('sqlite search index migration', () => {
  it('builds the FTS index for a v2 database and repairs a stale index on open', () => {
    const file = path.join(tmp('srch-mig-'), 'sessions.db')
    const st = new SqliteSessionStore(file)
    seed(st)
    st.close()
    // simulate a phase-2 database: no FTS table or triggers
    const db = new DatabaseSync(file)
    db.exec('DROP TRIGGER messages_fts_ai; DROP TRIGGER messages_fts_ad; DROP TRIGGER messages_fts_au; DROP TABLE messages_fts; PRAGMA user_version = 2;')
    db.close()
    const v3 = new SqliteSessionStore(file)
    expect(v3.search('econnreset').map((h) => h.id)).toEqual(['retry'])
    v3.close()
    // wipe the index behind the store's back: the count check rebuilds it
    const db2 = new DatabaseSync(file)
    db2.exec("INSERT INTO messages_fts(messages_fts) VALUES('delete-all')")
    expect((db2.prepare('PRAGMA user_version').get() as any).user_version).toBe(3)
    db2.close()
    const again = new SqliteSessionStore(file)
    expect(again.search('折扣计算').map((h) => h.id)).toEqual(['cart'])
    again.close()
  })
})
