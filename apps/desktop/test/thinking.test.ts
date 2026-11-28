import { describe, expect, it } from 'vitest'
import { mentionLabel, splitMentions } from '../src/renderer/src/lib/mentions'
import { builtinCommands, parseSlash, rankCommands } from '../src/renderer/src/lib/picker'
import { effectiveLevel, levelsFor, parseThinkId, thinkingBars } from '../src/renderer/src/lib/thinking'

describe('thinking levels', () => {
  const providers = [
    { id: 'deepseek', thinking: ['off', 'low', 'high', 'max'] },
    { id: 'openai', thinking: [] },
    { id: 'mock', thinking: ['max', 'off'] },
  ]
  it('lists levels per provider in display order', () => {
    expect(levelsFor(providers, 'deepseek')).toEqual(['off', 'low', 'high', 'max'])
    expect(levelsFor(providers, 'mock')).toEqual(['off', 'max'])
    expect(levelsFor(providers, 'openai')).toEqual([])
    expect(levelsFor(providers, 'nope')).toEqual([])
  })
  it('uses per-model levels when the server lists them (BL-052b)', () => {
    const ps = [{ id: 'conn:g', thinking: ['off', 'high'], modelThinking: { 'glm-5.1': ['high'], 'claude-3-5-haiku': [] } }]
    expect(levelsFor(ps, 'conn:g', 'glm-4.6')).toEqual(['off', 'high'])
    expect(levelsFor(ps, 'conn:g', 'glm-5.1')).toEqual(['high'])
    expect(levelsFor(ps, 'conn:g')).toEqual(['off', 'high'])
    expect(effectiveLevel(['high'], 'off')).toBeNull()
    expect(effectiveLevel(['low', 'high'], 'max')).toBe('high')
    expect(effectiveLevel(['off', 'low', 'high', 'max'], 'low')).toBe('low')
    expect(effectiveLevel([], 'high')).toBeNull()
    expect(effectiveLevel(['high'], undefined)).toBeNull()
  })
  it('parses menu ids', () => {
    expect(parseThinkId('think:high')).toBe('high')
    expect(parseThinkId('think:xhigh')).toBe('xhigh')
    expect(parseThinkId('think:default')).toBeNull()
    expect(parseThinkId('think:huge')).toBeUndefined()
    expect(parseThinkId('deepseek|deepseek-flash')).toBeUndefined()
  })
  it('maps all 6 levels (including xhigh) to meter bars and preserves 5-stop / 6-stop order', () => {
    expect([undefined, null, 'off', 'low', 'medium', 'high', 'xhigh', 'max'].map((t) => thinkingBars(t as any))).toEqual([0, 0, 0, 1, 2, 3, 4, 5])
    const ps = [
      {
        id: 'openai',
        thinking: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
        modelThinking: { 'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'] },
      },
    ]
    expect(levelsFor(ps, 'openai', 'gpt-6-sol')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(levelsFor(ps, 'openai', 'gpt-6-astra')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })
  it('offers /think only when the provider supports it (including xhigh)', () => {
    const modes = [{ value: 'default', label: 'Ask' }]
    const opts = [
      { value: 'default', label: 'Default' },
      { value: 'off', label: 'Off' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' },
    ]
    const on = builtinCommands({ modes, models: [], thinking: opts, canCompact: true, canNew: true })
    expect(rankCommands(on, '').map((r) => r.item.name)).toContain('think')
    expect(parseSlash('/think high', on)).toEqual({ kind: 'think', value: 'high' })
    expect(parseSlash('/think xhigh', on)).toEqual({ kind: 'think', value: 'xhigh' })
    expect(parseSlash('/think extra high', on)).toEqual({ kind: 'think', value: 'xhigh' })
    expect(parseSlash('/think HIGH', on)).toEqual({ kind: 'think', value: 'high' })
    expect(parseSlash('/think lots', on)).toEqual({ kind: 'unknown-option', command: 'think', arg: 'lots' })
    const off = builtinCommands({ modes, models: [], canCompact: true, canNew: true })
    expect(rankCommands(off, '').map((r) => r.item.name)).not.toContain('think')
    expect(parseSlash('/think high', off)).toBeNull()
  })
})

describe('splitMentions', () => {
  it('splits file and folder mentions out of text', () => {
    expect(splitMentions('Explain @src/router.ts and @src/components/ please')).toEqual([
      { kind: 'text', text: 'Explain ' },
      { kind: 'mention', path: 'src/router.ts', dir: false },
      { kind: 'text', text: ' and ' },
      { kind: 'mention', path: 'src/components/', dir: true },
      { kind: 'text', text: ' please' },
    ])
  })
  it('handles start of text, punctuation and root files', () => {
    expect(splitMentions('@README.md: fix typos.')).toEqual([
      { kind: 'mention', path: 'README.md', dir: false },
      { kind: 'text', text: ': fix typos.' },
    ])
    expect(splitMentions('see (@a/b.ts).')).toEqual([
      { kind: 'text', text: 'see (' },
      { kind: 'mention', path: 'a/b.ts', dir: false },
      { kind: 'text', text: ').' },
    ])
    expect(splitMentions('look at @docs/arch.md.')).toEqual([
      { kind: 'text', text: 'look at ' },
      { kind: 'mention', path: 'docs/arch.md', dir: false },
      { kind: 'text', text: '.' },
    ])
  })
  it('leaves emails, handles and bare @ alone', () => {
    for (const t of ['mail me at user@example.com', 'ping @alice about it', 'a @ b', 'no mentions here', '']) {
      expect(splitMentions(t)).toEqual(t ? [{ kind: 'text', text: t }] : [])
    }
  })
  it('keeps CJK text around mentions intact', () => {
    expect(splitMentions('解释 @src/路由.ts 的逻辑')).toEqual([
      { kind: 'text', text: '解释 ' },
      { kind: 'mention', path: 'src/路由.ts', dir: false },
      { kind: 'text', text: ' 的逻辑' },
    ])
  })
  it('labels chips by basename', () => {
    expect(mentionLabel('src/components/Button.tsx')).toBe('Button.tsx')
    expect(mentionLabel('src/components/')).toBe('components/')
    expect(mentionLabel('README.md')).toBe('README.md')
  })
})
