import { describe, expect, it } from 'vitest'
import { applyPick, builtinCommands, findTrigger, parseSlash, rankCommands, rankOptions, rankPaths, skillPrompt, type PathEntry, type SlashCommand } from '../src/renderer/src/lib/picker'

const modes = [
  { value: 'default', label: 'Ask' },
  { value: 'plan', label: 'Plan' },
  { value: 'acceptEdits', label: 'Accept edits' },
  { value: 'auto', label: 'Auto' },
]
const cmds: SlashCommand[] = [
  ...builtinCommands({ modes, models: [{ value: 'deepseek|deepseek-flash', label: 'deepseek-flash' }], canCompact: true, canNew: true }),
  { name: 'stock-report', kind: 'skill', description: 'How to write stock reports', args: '<task>' },
]
const entries = (paths: string[]): PathEntry[] => paths.map((path) => ({ path, dir: path.endsWith('/') }))
const tree = entries([
  'docs/',
  'src/',
  'src/components/',
  'README.md',
  'docs/architecture.md',
  'src/router.ts',
  'src/components/Button.tsx',
  'src/components/Composer.tsx',
  'src/math.js',
  'test/',
  'test/math.test.js',
])

describe('findTrigger', () => {
  it('opens the command picker only for / at the start', () => {
    expect(findTrigger('/', 1)).toEqual({ kind: 'command', query: '', start: 0, end: 1 })
    expect(findTrigger('/comp', 5)).toMatchObject({ kind: 'command', query: 'comp', end: 5 })
    expect(findTrigger('/comp', 3)).toMatchObject({ kind: 'command', query: 'co', end: 5 })
    expect(findTrigger('fix /etc', 8)).toBeNull()
    expect(findTrigger('/compact now', 12, cmds)).toBeNull() // compact has no options
  })
  it('offers options for /mode and /model arguments', () => {
    expect(findTrigger('/mode ', 6, cmds)).toEqual({ kind: 'option', command: 'mode', query: '', start: 6, end: 6 })
    expect(findTrigger('/mode pl', 8, cmds)).toMatchObject({ kind: 'option', command: 'mode', query: 'pl', start: 6 })
    expect(findTrigger('/mode plan x', 12, cmds)).toBeNull()
  })
  it('detects @ mentions after whitespace or at the start', () => {
    expect(findTrigger('@', 1)).toEqual({ kind: 'mention', query: '', start: 0, end: 1 })
    expect(findTrigger('look at @src/ro please', 15)).toEqual({ kind: 'mention', query: 'src/ro', start: 8, end: 15 })
    expect(findTrigger('look at @src/ro please', 13)).toMatchObject({ kind: 'mention', query: 'src/', end: 15 })
    expect(findTrigger('mail me@example.com', 19)).toBeNull()
    expect(findTrigger('@a b', 4)).toBeNull()
  })
})

describe('applyPick', () => {
  it('replaces the token and adds a space for files', () => {
    const t = findTrigger('see @comp now', 9)!
    expect(applyPick('see @comp now', t, '@src/components/Composer.tsx')).toEqual({ text: 'see @src/components/Composer.tsx now', caret: 33 })
    const t2 = findTrigger('see @comp', 9)!
    expect(applyPick('see @comp', t2, '@src/x.ts')).toEqual({ text: 'see @src/x.ts ', caret: 14 })
  })
  it('keeps the caret right after a folder for drilling in', () => {
    const t = findTrigger('@sr', 3)!
    expect(applyPick('@sr', t, '@src/', false)).toEqual({ text: '@src/', caret: 5 })
    expect(findTrigger('@src/', 5)).toMatchObject({ kind: 'mention', query: 'src/' })
  })
})

describe('rankCommands / rankOptions', () => {
  it('lists builtins before skills with an empty query and skips disabled ones', () => {
    const names = rankCommands(cmds, '').map((r) => r.item.name)
    expect(names).toEqual(['compact', 'optimize', 'evolve', 'mode', 'model', 'new', 'preset', 'stock-report'])
    const noCompact = builtinCommands({ modes, models: [], canCompact: false, canNew: true })
    expect(rankCommands(noCompact, '').map((r) => r.item.name)).toEqual(['optimize', 'evolve', 'mode', 'new', 'preset'])
  })
  it('fuzzy-matches names with hit positions', () => {
    const r = rankCommands(cmds, 'cmp')
    expect(r[0]!.item.name).toBe('compact')
    expect(r[0]!.hits).toEqual([0, 2, 3])
    expect(rankCommands(cmds, 'stock')[0]!.item.name).toBe('stock-report')
    expect(rankCommands(cmds, 'zzz')).toEqual([])
  })
  it('matches mode options by label or value', () => {
    expect(rankOptions(modes, 'acc')[0]!.item.value).toBe('acceptEdits')
    expect(rankOptions(modes, 'ask')[0]!.item.value).toBe('default')
  })
})

describe('rankPaths', () => {
  it('shows the top level first with an empty query', () => {
    expect(rankPaths(tree, '').slice(0, 5).map((r) => r.item.path)).toEqual(['docs/', 'src/', 'test/', 'README.md', 'src/components/'])
  })
  it('prefers file-name matches over path matches', () => {
    expect(rankPaths(tree, 'comp').map((r) => r.item.path).slice(0, 2).sort()).toEqual(['src/components/', 'src/components/Composer.tsx'])
    const r = rankPaths(tree, 'compos')
    expect(r[0]!.item.path).toBe('src/components/Composer.tsx')
    // hits point into the full path (at the file name)
    expect(r[0]!.hits[0]).toBe('src/components/'.length)
    expect(rankPaths(tree, 'math')[0]!.item.path).toBe('src/math.js')
    // `scb` only matches across the path (src/components/Button): still found, below name matches
    expect(rankPaths(tree, 'scbut').map((r) => r.item.path)).toEqual(['src/components/Button.tsx'])
  })
  it('browses a folder after a trailing slash', () => {
    expect(rankPaths(tree, 'src/').map((r) => r.item.path)).toEqual(['src/components/', 'src/math.js', 'src/router.ts'])
    expect(rankPaths(tree, 'src/components/b').map((r) => r.item.path)).toEqual(['src/components/Button.tsx'])
  })
  it('caps results and handles large trees quickly', () => {
    const big = entries(Array.from({ length: 20000 }, (_, i) => `pkg${i % 50}/src/file${i}.ts`))
    const t = performance.now()
    const r = rankPaths(big, 'file123', 50)
    expect(performance.now() - t).toBeLessThan(500)
    expect(r).toHaveLength(50)
    expect(r[0]!.item.path).toBe('pkg23/src/file123.ts')
  })
})

describe('parseSlash', () => {
  it('maps commands to actions', () => {
    expect(parseSlash('/compact', cmds)).toEqual({ kind: 'compact' })
    expect(parseSlash('/compact keep the API notes', cmds)).toEqual({ kind: 'compact', instructions: 'keep the API notes' })
    expect(parseSlash('/mode plan', cmds)).toEqual({ kind: 'mode', value: 'plan' })
    expect(parseSlash('/mode Accept edits', cmds)).toEqual({ kind: 'mode', value: 'acceptEdits' })
    expect(parseSlash('/mode ask', cmds)).toEqual({ kind: 'mode', value: 'default' })
    expect(parseSlash('/mode yolo', cmds)).toEqual({ kind: 'unknown-option', command: 'mode', arg: 'yolo' })
    expect(parseSlash('/model deepseek|deepseek-flash', cmds)).toEqual({ kind: 'model', value: 'deepseek|deepseek-flash' })
    expect(parseSlash('/new', cmds)).toEqual({ kind: 'new' })
    expect(parseSlash('/stock-report for May', cmds)).toEqual({ kind: 'skill', name: 'stock-report', rest: 'for May' })
  })
  it('leaves unknown or disabled commands as plain text', () => {
    expect(parseSlash('/etc/hosts is broken', cmds)).toBeNull()
    expect(parseSlash('/unknown', cmds)).toBeNull()
    const off = builtinCommands({ modes, models: [], canCompact: false, canNew: false })
    expect(parseSlash('/compact', off)).toBeNull()
  })
  it('builds the skill prompt', () => {
    expect(skillPrompt('stock-report', 'for May')).toBe('Use the stock-report skill: for May')
    expect(skillPrompt('stock-report', '')).toBe('Use the stock-report skill.')
  })
})
