import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearRepoMapCache, loadRepo, repoMapMemory } from '../src/codeintel/repo-map'
import { codeIndexStatus, clearCodeIndex, rebuildCodeIndex } from '../src/codeintel/index-status'
import { codeIndexWatchStatus, configureCodeIndexWatch, flushCodeIndexWatch, noteCodeChanges, stopCodeIndexWatch } from '../src/codeintel/watch'
import { createSession, ScriptedMockModel, type AgentEvent } from '../src'
import * as core from '../src'

let dir: string
let other: string
function write(root: string, files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), c)
  }
}
const repo = (root: string) =>
  write(root, {
    'src/money.ts': 'export interface Money { cents: number }\nexport function add(a: Money, b: Money): Money { return { cents: a.cents + b.cents } }\n',
    'src/cart.ts': "import { add, type Money } from './money'\nexport class Cart { total(): Money { return add({ cents: 1 }, { cents: 2 }) } }\n",
    'src/app.ts': "import { Cart } from './cart'\nexport function main() { return new Cart().total() }\n",
  })
const until = async (f: () => boolean, ms = 4000) => {
  const t0 = Date.now()
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
// mtime granularity: make sure a rewrite is seen as a change
const touchLater = (f: string, text: string) => {
  fs.writeFileSync(f, text)
  const t = new Date(Date.now() + 5000)
  fs.utimesSync(f, t, t)
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-watch-')))
  other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-watch-other-')))
  clearRepoMapCache()
  configureCodeIndexWatch({ edits: true, files: false, debounceMs: 30 })
})
afterEach(async () => {
  stopCodeIndexWatch()
  configureCodeIndexWatch({ edits: true, files: false, debounceMs: 400 })
  clearRepoMapCache()
  delete process.env.ODE_CODE_INDEX_WATCH
  for (const d of [dir, other]) fs.rmSync(d, { recursive: true, force: true })
})

describe('code index watch mode (BL-070c)', () => {
  it('is exported from @ode/core', () => {
    expect(typeof core.noteCodeChanges).toBe('function')
    expect(typeof core.configureCodeIndexWatch).toBe('function')
    expect(typeof core.codeIndexWatchStatus).toBe('function')
  })

  it('re-reads an edited file in the background so the next load parses nothing and reuses the graph', async () => {
    repo(dir)
    const first = await loadRepo(dir)
    expect(first.parsed).toBe(3)
    touchLater(path.join(dir, 'src/money.ts'), 'export interface Money { cents: number }\nexport function add(a: Money, b: Money): Money { return a }\nexport function sub(a: Money) { return a }\n')
    noteCodeChanges([path.join(dir, 'src/money.ts')])
    expect(codeIndexWatchStatus(dir).pending).toBe(true)
    await flushCodeIndexWatch(dir)
    const st = codeIndexWatchStatus(dir)
    expect(st).toMatchObject({ pending: false, running: false, refreshes: 1, last: { parsed: 1, files: 3, reason: 'edit', changed: ['src/money.ts'] } })
    expect(repoMapMemory(dir)!.build).toMatchObject({ parsed: 1, background: 'edit' })
    const next = await loadRepo(dir)
    expect(next.parsed).toBe(0)
    expect(next.byPath.get('src/money.ts')!.symbols.map((s) => s.name)).toContain('sub')
    // the graph was rebuilt by the refresh, so this load kept the very same object
    const again = await loadRepo(dir)
    expect(again.graph).toBe(next.graph)
  })

  it('batches several edits in a row into one refresh', async () => {
    repo(dir)
    await loadRepo(dir)
    for (const f of ['src/money.ts', 'src/cart.ts', 'src/app.ts']) {
      touchLater(path.join(dir, f), fs.readFileSync(path.join(dir, f), 'utf8') + '\n// x\n')
      noteCodeChanges([path.join(dir, f)])
    }
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir)).toMatchObject({ refreshes: 1, last: { parsed: 3, changed: ['src/app.ts', 'src/cart.ts', 'src/money.ts'] } })
  })

  it('ignores folders that were never indexed, non-code files, node_modules, and turns off with the env switch', async () => {
    repo(dir)
    repo(other)
    await loadRepo(dir)
    noteCodeChanges([path.join(other, 'src/money.ts')])
    noteCodeChanges([path.join(dir, 'README.md'), path.join(dir, 'node_modules/x/index.ts')])
    expect(codeIndexWatchStatus(dir).pending).toBe(false)
    expect(codeIndexWatchStatus(other).pending).toBe(false)
    expect(repoMapMemory(other)).toBeUndefined()
    process.env.ODE_CODE_INDEX_WATCH = '0'
    noteCodeChanges([path.join(dir, 'src/money.ts')])
    expect(codeIndexWatchStatus(dir)).toMatchObject({ edits: false, files: false, pending: false })
  })

  it('a command run in (or above) an indexed folder refreshes it, and a new file is picked up', async () => {
    repo(dir)
    await loadRepo(dir)
    write(dir, { 'src/tax.ts': 'export function tax(c: number) { return c / 10 }\n' })
    noteCodeChanges([path.dirname(dir)], 'command')
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir).last).toMatchObject({ reason: 'command', parsed: 1, files: 4 })
    expect((await loadRepo(dir)).parsed).toBe(0)
  })

  it('repeats the last load’s deny rules, so the refreshed graph is the one the next tool call needs', async () => {
    repo(dir)
    const exclude = (rel: string) => rel === 'src/app.ts'
    const first = await loadRepo(dir, { exclude })
    expect(first.files.map((f) => f.path)).not.toContain('src/app.ts')
    touchLater(path.join(dir, 'src/cart.ts'), fs.readFileSync(path.join(dir, 'src/cart.ts'), 'utf8') + '\nexport const n = 1\n')
    noteCodeChanges([path.join(dir, 'src/cart.ts')])
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir).last).toMatchObject({ files: 2, parsed: 1 })
    const refreshed = repoMapMemory(dir)
    expect(refreshed!.build!.files).toBe(2)
    const next = await loadRepo(dir, { exclude })
    expect(next.parsed).toBe(0)
  })

  it('a foreground load during the pause takes over (no second refresh); one during a refresh waits for it', async () => {
    repo(dir)
    await loadRepo(dir)
    touchLater(path.join(dir, 'src/app.ts'), 'export function main() { return 2 }\n')
    noteCodeChanges([path.join(dir, 'src/app.ts')])
    const r = await loadRepo(dir)
    expect(r.parsed).toBe(1)
    expect(codeIndexWatchStatus(dir)).toMatchObject({ pending: false, refreshes: 0 })
    await new Promise((res) => setTimeout(res, 80))
    expect(codeIndexWatchStatus(dir).refreshes).toBe(0)
    // now let the refresh start, then load while it runs
    touchLater(path.join(dir, 'src/app.ts'), 'export function main() { return 3 }\n')
    noteCodeChanges([path.join(dir, 'src/app.ts')])
    await until(() => codeIndexWatchStatus(dir).running || codeIndexWatchStatus(dir).refreshes > 0)
    const during = await loadRepo(dir)
    expect(during.parsed).toBe(0)
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir).refreshes).toBe(1)
  })

  it('shows up in the code-index status, and Clear forgets it', async () => {
    repo(dir)
    await loadRepo(dir)
    touchLater(path.join(dir, 'src/app.ts'), 'export function main() { return 4 }\n')
    noteCodeChanges([path.join(dir, 'src/app.ts')])
    await flushCodeIndexWatch(dir)
    const s = await codeIndexStatus(dir)
    expect(s.watch).toMatchObject({ edits: true, files: false, watching: 0, refreshes: 1, last: { reason: 'edit', parsed: 1 } })
    await clearCodeIndex(dir)
    expect((await codeIndexStatus(dir)).watch).toMatchObject({ refreshes: 0, pending: false })
    expect(codeIndexWatchStatus(dir).last).toBeUndefined()
    // a cleared folder isn't refreshed (watching never indexes on its own)
    noteCodeChanges([path.join(dir, 'src/app.ts')])
    expect(codeIndexWatchStatus(dir).pending).toBe(false)
  })

  it('with file watching on, an edit made outside the agent is re-read without any tool call', async () => {
    configureCodeIndexWatch({ files: true, debounceMs: 30 })
    repo(dir)
    await loadRepo(dir)
    // root + src
    expect(codeIndexWatchStatus(dir)).toMatchObject({ files: true, watching: 2, watchCapped: false })
    await new Promise((r) => setTimeout(r, 80))
    await flushCodeIndexWatch(dir)
    const beforeRefreshes = codeIndexWatchStatus(dir).refreshes
    touchLater(path.join(dir, 'src/cart.ts'), "import { add } from './money'\nexport class Cart { total() { return 1 } }\nexport class Basket {}\n")
    await until(() => codeIndexWatchStatus(dir).refreshes > beforeRefreshes)
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir).last).toMatchObject({ reason: 'file-watch' })
    expect(repoMapMemory(dir)!.build!.background).toBe('file-watch')
    const next = await loadRepo(dir)
    expect(next.parsed).toBe(0)
    expect(next.byPath.get('src/cart.ts')!.symbols.map((x) => x.name)).toContain('Basket')
    // turning it off closes the watchers
    configureCodeIndexWatch({ files: false })
    expect(codeIndexWatchStatus(dir).watching).toBe(0)
  })

  it('caps the folders it watches, shallow ones first; rebuild keeps watching', async () => {
    configureCodeIndexWatch({ files: true, maxDirs: 2 })
    repo(dir)
    write(dir, { 'src/a/one.ts': 'export const one = 1\n', 'src/b/two.ts': 'export const two = 2\n' })
    await loadRepo(dir)
    expect(codeIndexWatchStatus(dir)).toMatchObject({ watching: 2, watchCapped: true })
    await rebuildCodeIndex(dir)
    expect(codeIndexWatchStatus(dir).watching).toBe(2)
    configureCodeIndexWatch({ maxDirs: 400 })
  })

  it('the agent loop refreshes after an Edit, so the following RepoMap call parses nothing', async () => {
    repo(dir)
    await loadRepo(dir)
    const model = new ScriptedMockModel([
      { text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'src/app.ts' } }] },
      { text: 'Editing.', toolCalls: [{ name: 'Edit', input: { file_path: 'src/app.ts', old_string: 'return new Cart().total()', new_string: 'return new Cart().total() // edited' } }] },
      { text: 'Done.' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const out: AgentEvent[] = []
    for await (const e of s.send('edit')) {
      out.push(e)
      if (e.type === 'permission.request') s.respond(e.requestId, 'approve')
    }
    expect(out.filter((e) => e.type === 'tool.result').map((e: any) => e.isError)).toEqual([false, false])
    await until(() => codeIndexWatchStatus(dir).refreshes > 0 || codeIndexWatchStatus(dir).pending || codeIndexWatchStatus(dir).running, 2000)
    await flushCodeIndexWatch(dir)
    expect(codeIndexWatchStatus(dir).last).toMatchObject({ reason: 'edit', changed: ['src/app.ts'] })
    expect((await loadRepo(dir)).parsed).toBe(0)
  })
})
