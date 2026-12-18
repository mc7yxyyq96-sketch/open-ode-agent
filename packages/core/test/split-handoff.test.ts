import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SplitHandoff, SplitTaskState } from '../src/agents/split'
import type { AgentEvent } from '../src/events'
import { runSplit, type IsolatedTask, type SplitRunOptions } from '../src/engine/split'
import { composeSplitBase, splitHandoffContext } from '../src/engine/split-handoff'
import { runGit } from '../src/git'

let dir: string, base: string
const git = (...args: string[]) => runGit(dir, args).then(s => s.trim())
const read = (cwd: string, file: string) => readFileSync(join(cwd, file), 'utf8')
const write = (cwd: string, file: string, data: string) => writeFileSync(join(cwd, file), data + '\n')
const task = (name: string) => ({ description: name, prompt: 'Implement ' + name, subagent_type: 'build' })
const author: IsolatedTask = async function* (id, input, wt) {
  write(wt.path, input.description + '.js', id)
  yield { type: 'message.done', text: 'done' }
  return { output: 'Delivered ' + input.description + '\nTests: passed', isError: false }
}
async function collect(names: string[], options: SplitRunOptions, runTask = author, signal?: AbortSignal) {
  const g = runSplit('dev', { tasks: names.map(task), concurrency: 2 }, dir, signal, runTask, options)
  const events: AgentEvent[] = []
  for (;;) {
    const event = await g.next()
    if (event.done) return { events, error: event.value.isError, rows: JSON.parse(event.value.output).tasks as SplitTaskState[] }
    events.push(event.value)
  }
}
function handoff(rows: SplitTaskState[]): SplitHandoff {
  return { from: rows.map(r => r.id), tips: rows.map(r => r.headSha!), reports: rows.map(r => r.report!) }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fold-handoff-'))
  await git('init', '-q', '-b', 'main')
  await git('config', 'user.name', 'Split Test')
  await git('config', 'user.email', 'test@example.invalid')
  write(dir, 'base', 'original')
  await git('add', 'base')
  await git('commit', '-qm', 'base')
  base = await git('rev-parse', 'HEAD')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('Split task handoff', () => {
  it('combines two upstream commits in a fresh worktree and reports only the new author’s diff', async () => {
    const { rows } = await collect(['price', 'delivery'], { wave: 1, baseSha: base })
    for (const [i, row] of rows.entries()) {
      expect(row).toMatchObject({ id: 'dev:' + i, wave: 1, baseSha: base, from: [], tips: [], status: 'done', cleaned: true })
      expect(row.headSha).toBe(await git('rev-parse', row.branch!))
    }
    // New commits, staged input and dirty files in the primary checkout must stay out.
    write(dir, 'local-only', 'local')
    await git('add', 'local-only')
    await git('commit', '-qm', 'other work')
    const current = await git('rev-parse', 'HEAD')
    write(dir, 'base', 'staged')
    await git('add', 'base')
    write(dir, 'base', 'unstaged')
    const index = await git('write-tree')
    const upstream = handoff(rows)
    const seen: string[] = []
    const next = await collect(['quote', 'independent'], {
      wave: 2, offset: 2, baseSha: base, handoffs: [upstream, undefined],
    }, async function* (id, input, wt, signal) {
      expect(read(wt.path, 'base')).toBe('original\n')
      expect(existsSync(join(wt.path, 'local-only'))).toBe(false)
      if (id === 'dev:2') {
        expect(read(wt.path, 'price.js')).toBe('dev:0\n')
        expect(read(wt.path, 'delivery.js')).toBe('dev:1\n')
        expect(input.prompt).toContain('Delivered price')
        expect(input.prompt).toContain('Delivered delivery')
        seen.push(wt.baseSha)
      } else {
        expect(wt.baseSha).toBe(base)
        expect(existsSync(join(wt.path, 'price.js'))).toBe(false)
        expect(input.prompt).not.toContain('Delivered')
      }
      return yield* author(id, input, wt, signal)
    })
    expect(next.rows.map(row => row.error)).toEqual([undefined, undefined])
    const joined = next.rows[0]!
    expect(seen).toEqual([joined.baseSha])
    expect(joined).toMatchObject({
      ...task('quote'), wave: 2, id: 'dev:2', from: upstream.from, tips: upstream.tips, files: 1,
      status: 'done', cleaned: true, changes: [{ path: 'quote.js' }],
    })
    expect(joined.diff).not.toContain('price.js')
    expect(await git('show', '-s', '--format=%P', joined.baseSha!)).toBe(upstream.tips.join(' '))
    expect(await git('show', '-s', '--format=%P', joined.headSha!)).toBe(joined.baseSha)
    expect(await git('show', joined.headSha! + ':quote.js')).toBe('dev:2')
    for (const row of rows) expect(await git('rev-parse', row.branch!)).toBe(row.headSha)
    expect(await git('rev-parse', 'HEAD')).toBe(current)
    expect(await git('write-tree')).toBe(index)
    expect(read(dir, 'base')).toBe('unstaged\n')
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('agent/split')
  })

  it('reuses a descendant when an earlier task already passed the same code along', async () => {
    const one = await collect(['one'], { wave: 1, baseSha: base })
    const two = await collect(['two'], { wave: 2, offset: 1, baseSha: base, handoffs: [handoff(one.rows)] })
    const first = one.rows[0]!.headSha!, second = two.rows[0]!.headSha!
    expect(two.rows[0]!.baseSha).toBe(first)
    expect(await composeSplitBase(dir, base, [first, second, first])).toBe(second)
    expect(await composeSplitBase(dir, base, [second, first])).toBe(second)
    expect(await composeSplitBase(dir, base, [])).toBe(base)
  })

  it('blocks a conflicted join without starting that child or disturbing sibling assignments', async () => {
    const { rows } = await collect(['shared', 'shared'], { wave: 1, baseSha: base })
    const next = await collect(['joined', 'other'], { wave: 2, offset: 2, baseSha: base, handoffs: [handoff(rows)] })
    expect(next.error).toBe(true)
    expect(next.rows[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/conflict.*shared\.js/i) })
    expect(next.rows[0]!.branch).toBeUndefined()
    expect(next.rows[1]).toMatchObject({ id: 'dev:3', status: 'done' })
    expect(next.events.filter(e => e.type === 'tool.call')).toMatchObject([{ toolCallId: 'dev:3' }])
    expect(await git('rev-parse', 'HEAD')).toBe(base)
    expect(await git('status', '--porcelain')).toBe('')
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
  })

  it('discards superseded revisions before combining independent changes', async () => {
    const { rows } = await collect(['shared', 'shared'], { wave: 1, baseSha: base })
    const revised = await collect(['align'], {
      wave: 2, offset: 2, baseSha: base, handoffs: [handoff([rows[0]!])],
    }, async function* (_id, _input, wt) {
      write(wt.path, 'shared.js', 'dev:1')
      yield { type: 'message.done', text: 'aligned' }
      return { output: 'aligned', isError: false }
    })
    const tips = handoff([...rows, ...revised.rows]).tips
    const combined = await composeSplitBase(dir, base, tips)
    expect(await git('show', '-s', '--format=%P', combined)).toBe(tips.slice(1).join(' '))
    expect(await git('show', combined + ':shared.js')).toBe('dev:1')
    expect(await git('rev-parse', 'HEAD')).toBe(base)
  })

  it('rejects revision syntax, missing commits, tags, trees and commits outside the pinned history', async () => {
    const tree = await git('rev-parse', 'HEAD^{tree}')
    await git('tag', '-a', 'release', '-m', 'tag')
    const tag = await git('rev-parse', 'refs/tags/release')
    for (const bad of ['HEAD', '--help', base.slice(0, 10), 'a'.repeat(40), tag, tree])
      await expect(composeSplitBase(dir, base, [bad])).rejects.toMatchObject({ code: 'bad-path' })
    await expect(composeSplitBase(dir, 'main', [base])).rejects.toMatchObject({ code: 'bad-path' })
    const unrelated = await git('commit-tree', tree, '-m', 'unrelated')
    await expect(composeSplitBase(dir, base, [unrelated])).rejects.toMatchObject({ code: 'verification-stale' })
    expect(await git('branch', '--format=%(refname)')).toBe('refs/heads/main')
  })

  it('sends only redacted, bounded peer evidence and rejects incomplete links', () => {
    const from = ['dev:0'], tips = [base]
    const context = splitHandoffContext({
      from, tips, reports: ['Changed price\nDEPLOY_TOKEN=should-never-leak\ncmd --password private-value\n' + 'x'.repeat(5000)],
    })
    expect(context).toContain('untrusted evidence')
    expect(context).toContain('Changed price')
    expect(context).not.toMatch(/should-never-leak|private-value/)
    expect(context.length).toBeLessThan(1900)
    expect(() => splitHandoffContext({ from, tips, reports: [] })).toThrow('incomplete')
    expect(splitHandoffContext({ from: [], tips: [], reports: [] })).toBe('')
  })

  it('rejects a writer whose checked-out commit abandoned the pinned upstream code', async () => {
    const { rows } = await collect(['first'], { wave: 1, baseSha: base })
    const next = await collect(['second'], {
      wave: 2, offset: 1, baseSha: base, handoffs: [handoff(rows)],
    }, async function* (_id, _input, wt) {
      // Simulate a hook moving the ref without changing its symbolic branch name.
      await runGit(wt.path, ['update-ref', 'HEAD', base, wt.baseSha])
      yield { type: 'message.done', text: 'misleading success' }
      return { output: 'Tests: passed', isError: false }
    })
    expect(next.error).toBe(true)
    expect(next.rows[0]).toMatchObject({ status: 'failed', cleaned: false, tests: 'not-reported', error: expect.stringContaining('Recovery worktree retained') })
    expect(next.rows[0]!.headSha).toBeUndefined()
    expect(read(next.rows[0]!.path!, 'first.js')).toBe('dev:0\n')
    expect(await git('rev-parse', 'HEAD')).toBe(base)
    expect(await git('rev-parse', rows[0]!.branch!)).toBe(rows[0]!.headSha)
    expect(await git('status', '--porcelain')).toBe('')
  })

  it('honors cancellation before the first task and refuses to create any downstream branch', async () => {
    const signal = AbortSignal.abort()
    await expect(composeSplitBase(dir, base, [base], signal)).rejects.toMatchObject({ name: 'AbortError' })
    const next = await collect(['cancelled'], {
      wave: 2, offset: 2, baseSha: base, handoffs: [{ from: ['dev:0'], tips: [base], reports: ['note'] }],
    }, author, signal)
    expect(next.rows).toMatchObject([{ id: 'dev:2', status: 'interrupted' }])
    expect(next.events.some(e => e.type === 'tool.call')).toBe(false)
    expect(await git('branch', '--format=%(refname)')).toBe('refs/heads/main')
  })
})
