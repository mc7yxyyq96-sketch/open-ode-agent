import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { ARGS_EN, BUILTIN_ZH, localizeCommands, SKILL_ZH } from '../src/renderer/src/lib/command-names'
import { builtinCommands, findTrigger, parseSlash, rankCommands, shownName, type SlashCommand } from '../src/renderer/src/lib/picker'

// `/` commands in the Chinese UI: Chinese names (aliases) and descriptions; English names keep working.

const modes = [
  { value: 'default', label: 'Ask' },
  { value: 'plan', label: 'Plan' },
]
const base = (): SlashCommand[] => [
  ...builtinCommands({ modes, models: [{ value: 'p|m', label: 'm' }], thinking: [{ value: 'high', label: 'High' }], canCompact: true, canNew: true, canGoal: true, canRefine: true }),
  { name: 'code-review', kind: 'skill', description: SKILL_ZH['code-review']!.en, args: '<task>' },
  { name: 'stock-report', kind: 'skill', description: 'How to write stock reports', args: '<task>' },
]
const zh = () => localizeCommands(base(), 'zh-CN')

describe('localizeCommands', () => {
  it('leaves the English UI exactly as it was', () => {
    const en = localizeCommands(base(), 'en')
    expect(en).toEqual(base())
    expect(en.every((c) => !c.alias)).toBe(true)
    expect(en.find((c) => c.name === 'refine')!.description).toBe('Review this chat (masked first) and suggest up to 3 lessons')
  })

  it('gives every built-in a Chinese name and description in the Chinese UI', () => {
    const list = zh()
    for (const c of list.filter((c) => c.kind === 'builtin')) {
      expect(c.alias, c.name).toBe(BUILTIN_ZH[c.name]!.zh)
      expect(c.description).not.toMatch(/[A-Za-z]{4,}/)
    }
    const refine = list.find((c) => c.name === 'refine')!
    expect(shownName(refine)).toBe('复盘')
    expect(refine.description).toBe('复盘本次对话（先脱敏），最多提出 3 条经验')
    expect(refine.args).toBe('[重点]')
  })

  it('renames bundled skills but leaves your own skills alone', () => {
    const list = zh()
    const cr = list.find((c) => c.name === 'code-review')!
    expect(cr.alias).toBe('代码审查')
    expect(cr.description).toMatch(/^审查改动/)
    const mine = list.find((c) => c.name === 'stock-report')!
    expect(mine.alias).toBeUndefined()
    expect(mine.description).toBe('How to write stock reports')
    // a skill of yours named like a bundled one but with your own description keeps its text
    const own = localizeCommands([{ name: 'code-review', kind: 'skill', description: 'My review rules' }], 'zh-CN')[0]!
    expect(own.alias).toBeUndefined()
    expect(own.description).toBe('My review rules')
  })

  it('does not hand out an alias that another command already uses as its name', () => {
    const list = localizeCommands([...base(), { name: '复盘', kind: 'skill', description: 'x' }], 'zh-CN')
    expect(list.find((c) => c.name === 'refine')!.alias).toBeUndefined()
  })

  it('has unique Chinese names and a zh string for every description and argument hint', () => {
    const names = [...Object.values(BUILTIN_ZH), ...Object.values(SKILL_ZH)].map((n) => n.zh)
    expect(new Set(names).size).toBe(names.length)
    for (const c of builtinCommands({ modes, models: [], canCompact: true, canNew: true })) expect(ZH_CN[c.description], c.name).toBeTruthy()
    for (const s of Object.values(SKILL_ZH)) expect(ZH_CN[s.en], s.zh).toBeTruthy()
    for (const a of ARGS_EN) expect(ZH_CN[a], a).toBeTruthy()
    for (const k of ['Commands', 'Files and folders', 'No files match “{q}”', 'No files in this folder', 'Nothing matches “{q}”']) expect(ZH_CN[k], k).toBeTruthy()
    expect(Object.keys(BUILTIN_ZH).sort()).toEqual(builtinCommands({ modes, models: [], canCompact: true, canNew: true }).map((c) => c.name).sort())
  })

  it('knows every bundled skill and its shipped description', () => {
    const src = readFileSync(join(__dirname, '../../../packages/core/src/skills/builtin.ts'), 'utf8')
    const shipped = [...src.matchAll(/\n {4}name: '([^']+)',\n {4}description: (['"])(.*?)\2,/g)].map((m) => [m[1]!, m[3]!])
    expect(shipped.length).toBeGreaterThan(10)
    expect(Object.fromEntries(Object.entries(SKILL_ZH).map(([k, v]) => [k, v.en]))).toEqual(Object.fromEntries(shipped))
  })
})

describe('Chinese and English command names', () => {
  it('runs a command typed by its Chinese or its English name', () => {
    const list = zh()
    expect(parseSlash('/复盘', list)).toEqual({ kind: 'refine' })
    expect(parseSlash('/复盘 测试为什么慢', list)).toEqual({ kind: 'refine', note: '测试为什么慢' })
    expect(parseSlash('/refine', list)).toEqual({ kind: 'refine' })
    expect(parseSlash('/压缩 只保留结论', list)).toEqual({ kind: 'compact', instructions: '只保留结论' })
    expect(parseSlash('/新会话', list)).toEqual({ kind: 'new' })
    expect(parseSlash('/模式 plan', list)).toEqual({ kind: 'mode', value: 'plan' })
    expect(parseSlash('/代码审查 看看 main', list)).toEqual({ kind: 'skill', name: 'code-review', rest: '看看 main' })
    expect(parseSlash('/code-review 看看 main', list)).toEqual({ kind: 'skill', name: 'code-review', rest: '看看 main' })
  })

  it('accepts Chinese names after switching back to English only where they exist', () => {
    const en = localizeCommands(base(), 'en')
    expect(parseSlash('/refine', en)).toEqual({ kind: 'refine' })
    // the English UI has no aliases, so a Chinese word is ordinary text
    expect(parseSlash('/复盘', en)).toBeNull()
    expect(parseSlash('/etc/hosts is broken', zh())).toBeNull()
  })

  it('filters the menu by Chinese name, English name, or pinyin', () => {
    const list = zh()
    expect(rankCommands(list, '复')[0]!.item.name).toBe('refine')
    expect(rankCommands(list, '复盘')[0]!.hits).toEqual([0, 1])
    expect(rankCommands(list, 'ref')[0]!.item.name).toBe('refine')
    expect(rankCommands(list, 'fupan')[0]!.item.name).toBe('refine')
    expect(rankCommands(list, 'fp')[0]!.item.name).toBe('refine')
    expect(rankCommands(list, 'daima')[0]!.item.name).toBe('code-review')
  })

  it('opens the menu for a Chinese name and its options', () => {
    const list = zh()
    expect(findTrigger('/复', 2, list)).toMatchObject({ kind: 'command', query: '复' })
    expect(findTrigger('/模式 pl', 6, list)).toMatchObject({ kind: 'option', command: 'mode', query: 'pl' })
  })

  it('keeps filtering while a Chinese IME composes pinyin', () => {
    const list = zh()
    // some IMEs separate syllables with ' or a space in the composition text
    for (const draft of ['/fu', "/fu'pan", '/fu pan']) {
      const t = findTrigger(draft, draft.length, list, { composing: true })
      expect(t, draft).toMatchObject({ kind: 'command' })
      expect(rankCommands(list, t!.kind === 'command' ? t!.query : '')[0]!.item.name, draft).toBe('refine')
    }
    // outside composition `/fu pan` is a command with an argument, as before
    expect(findTrigger('/fu pan', 7, list)).toBeNull()
  })
})
