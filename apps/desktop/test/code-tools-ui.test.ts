import { describe, expect, it } from 'vitest'
import { autoDiagnosticsOutcome, codeToolArg, codeToolOutcome, splitAutoDiagnostics } from '../src/renderer/src/lib/code-tools'
import { EXPLORE_TOOLS, exploreSummary } from '../src/renderer/src/lib/group'

describe('BL-071 code tool cards', () => {
  it('reads outcomes from the tool output', () => {
    expect(codeToolOutcome('CodeOutline', 'src/a.ts — 40 lines, TypeScript, 7 declarations. Lines are …')).toBe('7 declarations')
    expect(codeToolOutcome('CodeOutline', 'src/a.ts — 1 lines, TypeScript: no declarations found.')).toBe('no declarations')
    expect(codeToolOutcome('CodeSymbol', '1 declaration of "run":\n\nsrc/core/engine.ts:7-10 · method (exported) · Engine › run()')).toBe('engine.ts:7-10')
    expect(codeToolOutcome('CodeSymbol', '3 declarations of "run":\n\n…')).toBe('3 matches')
    expect(codeToolOutcome('CodeSymbol', 'No declaration named "zz".')).toBe('not found')
    expect(codeToolOutcome('CodeImpact', 'Impact of src/a.ts: 4 files and 1 test depend on it (up to 3 levels; …)')).toBe('4 files · 1 test')
    expect(codeToolOutcome('CodeImpact', 'Nothing in the repo depends on src/app.ts (…)')).toBe('no dependents')
    expect(codeToolOutcome('Read', 'x')).toBeUndefined()
    // BL-071b
    const both = 'Callers of run (function) · a.ts:1-3: 4 call sites in 2 places, up to 2 levels. …\n\nPossible calls (3; receiver type unknown — may be another run):\n\nCalls made by run (function) · a.ts:1-3: 5 functions in this repo, up to 1 level.'
    expect(codeToolOutcome('CodeCalls', both)).toBe('4 calls · 2 callers · 3 possible · calls 5')
    expect(codeToolOutcome('CodeCalls', 'No calls to lonely found — lonely (function) · a.ts:1.')).toBe('no callers')
    expect(codeToolOutcome('CodeCalls', 'Callers of f (function) · a.ts:1: 1 call site in 1 place, up to 1 level.')).toBe('1 call · 1 caller')
    expect(codeToolOutcome('CodeCalls', 'No function, method or class named "zz".')).toBe('not found')
    // BL-071c
    const ind = 'No calls to fmt found — fmt (function) · a.ts:1.\n\nPassed as a value (2; callbacks, handlers, bound methods — called indirectly from there):\n  b.ts:3 in all│ xs.map(fmt)   ‹argument›\n\nOverridden in: Sub.fmt a.ts:9, Other.fmt c.ts:2 — calls on those instances go there instead.'
    expect(codeToolOutcome('CodeCalls', ind)).toBe('no callers · 2 as value · 2 overrides')
    expect(codeToolArg('CodeCalls', { name: 'send', include_possible: true }, (p) => p)).toBe('send · all possible')
    // BL-072
    expect(codeToolOutcome('Diagnostics', 'Diagnostics (tsserver): 2 errors, 1 warning in 1 of 3 files\n…')).toBe('2 errors · 1 warning')
    expect(codeToolOutcome('Diagnostics', 'Diagnostics (tsserver): 0 errors, 3 warnings in 2 of 3 files')).toBe('3 warnings')
    expect(codeToolOutcome('Diagnostics', 'No problems in 4 files (tsserver).')).toBe('no problems')
    expect(codeToolOutcome('Diagnostics', '2 files not checked: no TypeScript language server …')).toBe('no language server')
    expect(codeToolOutcome('FindReferences', 'References to total (a.ts:3:7): 5 references in 3 files (tsserver)')).toBe('5 references · 3 files')
    expect(codeToolOutcome('RenameSymbol', 'Renamed total → sum: 1 edit in 1 file (tsserver)')).toBe('1 edit · 1 file')
    // BL-072d
    expect(codeToolOutcome('RenameSymbol', 'Renamed Cart → Basket: 4 edits in 2 files (tsserver); also moved 1 file · deleted 2 files\n\n…')).toBe('4 edits · 2 files · moved 1 file · deleted 2 files')
    expect(codeToolOutcome('MoveFile', 'Moved src/a.ts → src/b/a.ts; updated 3 import edits in 2 files (tsserver)\n\n…')).toBe('3 imports updated · 2 files')
    expect(codeToolOutcome('MoveFile', 'Moved src/a.ts → src/c.ts; imports not updated: no language server handles these files')).toBe('imports not updated')
    expect(codeToolOutcome('MoveFile', 'Moved src/u → src/t (folder, 3 files); no imports to update (tsserver)')).toBe('no imports to update')
    expect(codeToolOutcome('MoveFile', 'src/c.ts already exists — move it away first or pick another name.')).toBeUndefined()
    // BL-072b
    expect(codeToolOutcome('GoToDefinition', 'Definition of t (a.ts:3:7): 1 location (fake)\n\nsrc/core/price.ts:4:17 · function · t()')).toBe('price.ts:4')
    expect(codeToolOutcome('GoToDefinition', 'Definition of t (a.ts:3:7): 3 locations (fake)\n\n…')).toBe('3 locations')
    expect(codeToolOutcome('GoToDefinition', 'No language server (x) — 2 declarations named "t" from the code index (…):')).toBe('by name')
    expect(codeToolOutcome('GoToDefinition', 'Definition of if (a.ts:1:1): none found by fake — …')).toBe('not found')
    expect(codeToolOutcome('TypeInfo', 'x at a.ts:1:7 (fake):\n```ts\nconst x: number\n```')).toBe('const x: number')
    expect(codeToolOutcome('TypeInfo', 'No type information for if (a.ts:1:1) from fake — …')).toBe('no type')
    expect(codeToolOutcome('TypeInfo', 'No language server (x) — declared signature of f in a.ts:1 (no inferred types):\nf()')).toBe('declared')
  })

  it('summarises the arguments', () => {
    const rel = (p: string) => p.replace('/ws/', '')
    expect(codeToolArg('CodeOutline', { path: '/ws/src/a.ts' }, rel)).toBe('src/a.ts')
    expect(codeToolArg('CodeSymbol', { name: 'Engine.run', kind: 'method', path: '/ws/src' }, rel)).toBe('Engine.run (method) in src')
    expect(codeToolArg('CodeImpact', { target: '/ws/src/a.ts', depth: 2 }, rel)).toBe('src/a.ts · depth 2')
    expect(codeToolArg('CodeImpact', { target: 'makeEngine' }, rel)).toBe('makeEngine')
    expect(codeToolArg('CodeCalls', { name: 'Cart.total' }, rel)).toBe('Cart.total')
    expect(codeToolArg('Diagnostics', {}, rel)).toBe('files touched in this chat')
    expect(codeToolArg('FindReferences', { path: '/ws/src/a.ts', symbol: 'total' }, rel)).toBe('total in src/a.ts')
    expect(codeToolArg('RenameSymbol', { path: '/ws/src/a.ts', line: 3, symbol: 'total', new_name: 'sum' }, rel)).toBe('total → sum in src/a.ts:3')
    expect(codeToolArg('MoveFile', { from: '/ws/src/a.ts', to: '/ws/lib/' }, rel)).toBe('src/a.ts → lib/')
    expect(codeToolArg('GoToDefinition', { path: '/ws/src/a.ts', line: 3, symbol: 'total', target: 'type' }, rel)).toBe('total in src/a.ts:3 · type')
    expect(codeToolArg('TypeInfo', { path: '/ws/src/a.ts', symbol: 'x' }, rel)).toBe('x in src/a.ts')
    expect(codeToolArg('CodeCalls', { name: 'run', direction: 'both', depth: 3, path: '/ws/src' }, rel)).toBe('run · both · depth 3 in src')
  })

  it('groups into the Explored row and counts code lookups apart', () => {
    for (const n of ['CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls']) expect(EXPLORE_TOOLS.has(n)).toBe(true)
    const t = (name: string, input: any = {}) => ({ kind: 'tool', id: name, name, input, status: 'done', output: '' }) as any
    expect(exploreSummary([t('Read', { file_path: 'a' }), t('Grep'), t('CodeSymbol'), t('CodeImpact')])).toBe('Explored 1 file, 1 search, 2 code lookups')
  })
})

describe('BL-072c Symbols card', () => {
  it('reads outcomes and arguments', () => {
    expect(codeToolOutcome('Symbols', 'Symbols in src/price.ts (fake): 7 symbols, 2 locals inside functions hidden. Lines are …')).toBe('7 symbols')
    expect(codeToolOutcome('Symbols', 'Symbols in src/price.ts (fake): 1 match for "item" (parents shown for context).')).toBe('1 match')
    expect(codeToolOutcome('Symbols', 'Symbols matching "apply" in this project: 3 results (fake) (+2 in libraries, not listed). Lines are …')).toBe('3 results · +2 in libraries')
    expect(codeToolOutcome('Symbols', 'Symbols matching "a" in src: 1 result (fake). Lines are …')).toBe('1 result')
    expect(codeToolOutcome('Symbols', 'No symbols matching "zz" in this project (fake).')).toBe('not found')
    expect(codeToolOutcome('Symbols', 'No language server (none started) — 2 declarations matching "a" from the code index (by name; no locals or library code):')).toBe('code index · 2 results')
    expect(codeToolOutcome('Symbols', 'No language server (x) — no declaration in the code index whose name contains "zz" — try Grep.')).toBe('not found')
    const rel = (p: string) => p.replace('/ws/', '')
    expect(codeToolArg('Symbols', { path: '/ws/src/a.ts' }, rel)).toBe('src/a.ts')
    expect(codeToolArg('Symbols', { query: 'apply', kind: 'function', path: '/ws/src' }, rel)).toBe('"apply" (function) in src')
    expect(EXPLORE_TOOLS.has('Symbols')).toBe(true)
  })
})

describe('BL-072b auto-diagnostics on edit cards', () => {
  it('splits the appended problems from the edit result', () => {
    expect(splitAutoDiagnostics('Edited a.ts\n@@ -1 +1 @@')).toEqual({ body: 'Edited a.ts\n@@ -1 +1 @@' })
    expect(splitAutoDiagnostics(undefined)).toEqual({ body: undefined })
    const out = 'Edited a.ts\n@@ -1 +1 @@\n-a\n+b\n\n[Diagnostics after this edit (fake): 2 new errors + 1 error (1 more was already there before)]\na.ts\n  1:1  error 1234  boom'
    const r = splitAutoDiagnostics(out)
    expect(r.body).toBe('Edited a.ts\n@@ -1 +1 @@\n-a\n+b')
    expect(r.diag).toEqual({ head: 'Diagnostics after this edit (fake): 2 new errors + 1 error (1 more was already there before)', text: 'a.ts\n  1:1  error 1234  boom', count: 3, warnings: 0, earlier: 0 })
    expect(autoDiagnosticsOutcome(r.diag!.head)).toBe('2 new errors + 1 error')
    expect(autoDiagnosticsOutcome('Diagnostics after this edit (fake): 1 new error')).toBe('1 new error')
  })
})

describe('BL-072e warnings and batched edits on edit cards', () => {
  it('counts warnings and earlier edits apart from errors', () => {
    const warn = splitAutoDiagnostics('Edited a.ts\n\n[Diagnostics after this edit (fake): 2 new warnings]\na.ts\n  1:1  warning 1234  unused')
    expect(warn.diag).toMatchObject({ count: 0, warnings: 2, earlier: 0 })
    const both = splitAutoDiagnostics('Edited b.ts\n\n[Diagnostics after this edit and the 2 before it in this step (fake): 1 new error, 1 new warning + 3 warnings (1 more was already there before)]\nb.ts\n  1:1  error 1  x')
    expect(both.body).toBe('Edited b.ts')
    expect(both.diag).toMatchObject({ count: 1, warnings: 4, earlier: 2 })
    expect(autoDiagnosticsOutcome(both.diag!.head)).toBe('1 new error, 1 new warning + 3 warnings')
    const failed = splitAutoDiagnostics('old_string not found in c.ts\n\n[Diagnostics after the earlier edit in this step (fake): 1 error]\na.ts\n  1:1  error 1  x')
    expect(failed.body).toBe('old_string not found in c.ts')
    expect(failed.diag).toMatchObject({ count: 1, earlier: 1 })
  })
})
