import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@ode/client'
import { dateBucket, groupByDate, relTime } from '../src/renderer/src/lib/dates'
import { fuzzy, rank } from '../src/renderer/src/lib/fuzzy'
import { exploreSummary, groupRows } from '../src/renderer/src/lib/group'
import { createThemeStore, loadPref, nextPref, resolveTheme, THEME_KEY } from '../src/renderer/src/lib/theme'
import { markTokens, pairedRanges, splitRows, wordDiff } from '../src/renderer/src/lib/worddiff'

const tool = (id: string, name: string, input: any = {}, status: any = 'done'): ChatItem => ({ kind: 'tool', id, name, input, status })

describe('groupRows', () => {
  it('collapses consecutive Read/Grep/Glob into one explore row', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u', text: 'fix it' },
      tool('1', 'Glob', { pattern: 'src/**' }),
      tool('2', 'Read', { file_path: 'a.js' }),
      tool('3', 'Read', { file_path: 'b.js' }),
      tool('4', 'Grep', { pattern: 'x' }),
      tool('5', 'Edit', { file_path: 'a.js' }),
      tool('6', 'Read', { file_path: 'c.js' }),
    ]
    const rows = groupRows(items)
    expect(rows.map((r) => r.kind)).toEqual(['item', 'explore', 'item', 'item'])
    const g = rows[1] as Extract<(typeof rows)[number], { kind: 'explore' }>
    expect(g.items.map((t) => t.id)).toEqual(['1', '2', '3', '4'])
    expect(exploreSummary(g.items)).toBe('Explored 2 files, 2 searches')
    // a lone Read stays a normal row
    expect((rows[3] as any).item.id).toBe('6')
  })

  it('keeps a Read that returned an image out of the explore group so its thumbnail shows (BL-061b)', () => {
    const img = { ...(tool('2', 'Read', { file_path: 'shot.png' }) as any), images: [{ path: '/w/shot.png', mediaType: 'image/png' }] }
    const rows = groupRows([tool('1', 'Read', { file_path: 'a.js' }), img, tool('3', 'Read', { file_path: 'b.js' }), tool('4', 'Grep', { pattern: 'x' })])
    expect(rows.map((r) => r.kind)).toEqual(['item', 'item', 'explore'])
    expect((rows[1] as any).item.id).toBe('2')
  })

  it('keeps failed lookups visible and breaks groups on text, thinking and TodoWrite', () => {
    const items: ChatItem[] = [
      tool('1', 'Read', { file_path: 'a' }),
      tool('2', 'Read', { file_path: 'missing' }, 'error'),
      tool('3', 'Read', { file_path: 'b' }),
      { kind: 'reasoning', id: 'r', text: 'hm', streaming: false },
      tool('4', 'Read', { file_path: 'c' }),
      tool('5', 'Read', { file_path: 'c' }, 'running'),
      tool('6', 'TodoWrite', { todos: [] }),
    ]
    const rows = groupRows(items)
    expect(rows.map((r) => r.kind)).toEqual(['item', 'item', 'item', 'item', 'explore', 'todo'])
    const g = rows[4] as any
    expect(exploreSummary(g.items)).toBe('Exploring 1 file')
  })
})

describe('theme store', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
  }
  const media = (matches: boolean) => {
    const fs = new Set<(e: { matches: boolean }) => void>()
    return {
      matches,
      addEventListener: (_: 'change', f: any) => void fs.add(f),
      removeEventListener: (_: 'change', f: any) => void fs.delete(f),
      fire(m: boolean) {
        this.matches = m
        fs.forEach((f) => f({ matches: m }))
      },
    }
  }

  it('resolves, cycles and validates preferences', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect([nextPref('system'), nextPref('dark'), nextPref('light')]).toEqual(['dark', 'light', 'system'])
    const s = mem()
    s.setItem(THEME_KEY, 'neon')
    expect(loadPref(s)).toBe('system')
  })

  it('follows the OS while on system, persists overrides and notifies', () => {
    const s = mem()
    const mq = media(true)
    const applied: string[] = []
    const store = createThemeStore({ storage: s, media: mq, apply: (t) => applied.push(t) })
    let n = 0
    store.subscribe(() => n++)
    expect(store.theme).toBe('dark')
    mq.fire(false)
    expect(store.theme).toBe('light')
    store.set('dark')
    expect(s.m.get(THEME_KEY)).toBe('dark')
    mq.fire(false) // ignored: explicit preference wins
    expect(store.theme).toBe('dark')
    expect(applied).toEqual(['dark', 'light', 'dark'])
    expect(n).toBe(2)
    // a new store (app restart) reads the saved preference
    expect(createThemeStore({ storage: s, media: media(false) }).theme).toBe('dark')
    store.dispose()
  })
})

describe('dates', () => {
  const now = new Date(2026, 9, 28, 15, 0).getTime()
  it('buckets by calendar day', () => {
    expect(dateBucket(new Date(2026, 9, 28, 0, 1).getTime(), now)).toBe('Today')
    expect(dateBucket(new Date(2026, 9, 27, 23, 0).getTime(), now)).toBe('Yesterday')
    expect(dateBucket(new Date(2026, 9, 23).getTime(), now)).toBe('Previous 7 days')
    expect(dateBucket(new Date(2026, 9, 1).getTime(), now)).toBe('Previous 30 days')
    expect(dateBucket(new Date(2025, 0, 1).toISOString(), now)).toBe('Older')
    const g = groupByDate([{ t: now - 1000 }, { t: now - 3 * 86_400_000 }, { t: now - 2000 }], (x) => x.t, now)
    expect(g.map((x) => [x.label, x.items.length])).toEqual([
      ['Today', 2],
      ['Previous 7 days', 1],
    ])
    expect(relTime(now - 5 * 60_000, now)).toBe('5m')
  })
})

describe('fuzzy', () => {
  it('matches subsequences and prefers word starts', () => {
    expect(fuzzy('nses', 'New session')).not.toBeNull()
    expect(fuzzy('xyz', 'New session')).toBeNull()
    const items = [
      { id: 'a', label: 'Toggle theme' },
      { id: 'b', label: 'New session' },
      { id: 'c', label: 'Switch to Plan mode' },
    ]
    expect(rank(items, 'ns')[0]!.id).toBe('b')
    expect(rank(items, 'plan')[0]!.id).toBe('c')
    expect(rank(items, '', ['c'])[0]!.id).toBe('c')
  })
})

describe('word diff', () => {
  it('marks only the changed words', () => {
    const a = 'return cents - percent'
    const b = 'return Math.round(cents * (1 - percent / 100))'
    const d = wordDiff(a, b)
    expect(d.a).toEqual([])
    expect(d.b.map(([s, e]) => b.slice(s, e))).toEqual(['Math.round(', '* (1', '/ 100))'])
    const d2 = wordDiff('let total = 5', 'let sum = 5')
    expect(d2.a.map(([s, e]) => 'let total = 5'.slice(s, e))).toEqual(['total'])
  })

  it('skips word marks on rewritten lines and pairs a deletion with its most similar addition', () => {
    expect(wordDiff('return cents - percent', 'if (x < 0) throw new RangeError(msg)')).toEqual({ a: [], b: [] })
    const lines = [
      { n: '12', sign: '-' as const, text: '  return cents - percent' },
      { n: '12', sign: '+' as const, text: '  if (percent < 0 || percent > 100) throw new RangeError(`bad`)' },
      { n: '13', sign: '+' as const, text: '  return Math.round(cents * (1 - percent / 100))' },
    ]
    const r = pairedRanges(lines)
    expect(r.has(1)).toBe(false)
    expect(r.get(0)).toEqual([])
    expect(r.get(2)!.length).toBeGreaterThan(0)
  })

  it('pairs deletions with additions for split and unified views', () => {
    const lines = [
      { n: '1', sign: ' ' as const, text: 'a' },
      { n: '2', sign: '-' as const, text: 'const old = x' },
      { n: '2', sign: '+' as const, text: 'const neu = x' },
      { n: '3', sign: '+' as const, text: 'extra' },
      { n: '', sign: '…' as const, text: '…' },
    ]
    const rows = splitRows(lines)
    expect(rows).toHaveLength(4)
    expect(rows[1]).toMatchObject({ left: { text: 'const old = x' }, right: { text: 'const neu = x' } })
    expect(rows[2]).toMatchObject({ left: undefined, right: { text: 'extra' } })
    expect(rows[3]!.gap).toBe('…')
    const pr = pairedRanges(lines)
    expect(pr.get(1)).toEqual([[6, 9]])
    expect(pr.has(3)).toBe(false)
    const toks = markTokens([{ content: 'new ' }, { content: 'x' }], [[0, 3]])
    expect(toks).toEqual([{ content: 'new', mark: true }, { content: ' ', mark: false }, { content: 'x', mark: false }])
  })
})

describe('design tokens', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, '../src/renderer/src/theme/tokens.css'), 'utf8')
  const block = (sel: string) => {
    const i = css.indexOf(sel)
    return css.slice(i, css.indexOf('}', i))
  }
  const vars = (b: string) => Object.fromEntries([...b.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]))
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
  }
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
    return (x! + 0.05) / (y! + 0.05)
  }
  const dark = vars(block(":root[data-theme='dark']"))
  const light = { ...dark, ...vars(block(":root[data-theme='light']")) }
  for (const [name, t] of [
    ['dark', dark],
    ['light', light],
  ] as const) {
    it(`${name} theme text meets WCAG AA (4.5:1)`, () => {
      const fails: string[] = []
      for (const bg of ['bg', 'bg-sidebar', 'surface-1', 'surface-2'])
        for (const fg of ['text-1', 'text-2', 'text-3', 'accent', 'success', 'warn', 'danger', 'shiki-token-comment', 'shiki-token-keyword', 'shiki-token-string', 'shiki-token-function', 'shiki-token-constant'])
          if (ratio(t[fg]!, t[bg]!) < 4.5) fails.push(`${fg} on ${bg}: ${ratio(t[fg]!, t[bg]!).toFixed(2)}`)
      if (ratio(t['text-on-accent']!, t.accent!) < 4.5) fails.push('text-on-accent on accent')
      expect(fails).toEqual([])
    })
  }
  it('stylesheets other than tokens.css use no raw hex colors', () => {
    const dir = path.join(import.meta.dirname, '../src/renderer/src')
    const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.css') && !f.endsWith('tokens.css'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(fs.readFileSync(path.join(dir, f), 'utf8').match(/#[0-9a-f]{3,8}\b/gi) ?? [], f).toEqual([])
  })
})
