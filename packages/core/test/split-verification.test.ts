import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGit } from '../src/git'
import { createWorktree, mergeWorktree } from '../src/git/worktree'
import { mergeSplitBranch, mergeSplitOrdered } from '../src/engine/split-merge'
import { isSplitRepairSource, verifySplitCandidate, type SplitVerificationContext, type SplitVerifyProgress } from '../src/engine/split-verification'

let dir: string, base: string
const git = (...args: string[]) => runGit(dir, args).then(r => r.trim())
const write = (cwd: string, filename: string, body: string) => writeFileSync(join(cwd, filename), body + '\n')
const read = (cwd: string, filename: string) => readFileSync(join(cwd, filename), 'utf8').trim()
const pass = async () => ({ exitCode: 0, output: 'ok' })
const check = ({ worktree }: SplitVerificationContext) => {
  const result = spawnSync(process.execPath, ['--test', 'feature.test.mjs'], { cwd: worktree.path, encoding: 'utf8' })
  return Promise.resolve({ exitCode: result.status, output: result.stdout + result.stderr })
}
const branch = async (id: string, value: string, file = 'feature.mjs') => {
  const name = 'agent/split-' + id
  await git('checkout', '-qb', name)
  write(dir, file, value)
  await git('add', '--', file)
  await git('commit', '-qm', id)
  await git('checkout', '-q', 'main')
  return name
}
const baseline = async () => {
  expect(await git('rev-parse', 'HEAD')).toBe(base)
  expect(await git('status', '--porcelain')).toBe('')
  expect(existsSync(join(dir, '.git', 'MERGE_HEAD'))).toBe(false)
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'split-verify-'))
  await git('init', '-q', '-b', 'main')
  await git('config', 'user.name', 'Split Test')
  await git('config', 'user.email', 'split@example.invalid')
  write(dir, 'feature.mjs', 'export const value = 0')
  write(dir, 'feature.test.mjs', "import assert from 'node:assert/strict'; import {value} from './feature.mjs'; assert.equal(value, 2)")
  await git('add', '.')
  await git('commit', '-qm', 'baseline')
  base = await git('rev-parse', 'HEAD')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the Split test gate', () => {
  it('blocks unverified work, forged proofs and failed real tests, including a false passed report', async () => {
    const b = await branch('wrong', 'export const value = 1')
    const result = await verifySplitCandidate(dir, [b], { run: async ctx => ({ ...await check(ctx), output: 'Tests: passed' }) })
    expect(result).toMatchObject({ status: 'failed', exitCode: 1, repairs: 0 })
    expect(result.proof).toBeUndefined()
    await expect(mergeSplitBranch(dir, b)).rejects.toMatchObject({ code: 'verification-required' })
    await expect(mergeSplitOrdered(dir, [b], { proof: JSON.parse('{"status":"passed"}') })).rejects.toMatchObject({ code: 'verification-required' })
    await expect(mergeSplitBranch(dir, 'main')).rejects.toMatchObject({ code: 'bad-path' })
    await expect(mergeSplitBranch(dir, 'agent/missing')).rejects.toMatchObject({ code: 'not-found' })
    await baseline()
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
  })

  it('routes a real failure back to the author, tests a pristine checkout and fast-forwards the exact tested candidate once', async () => {
    const b = await branch('wrong', 'export const value = 1')
    const other = await branch('docs', 'demo', 'README.md')
    const phases: SplitVerifyProgress['phase'][] = []
    const testDirs: string[] = []
    const result = await verifySplitCandidate(dir, [b, other], {
      run: async ctx => {
        await ctx.assertClean()
        expect(await runGit(ctx.worktree.path, ['rev-parse', 'HEAD'])).toContain(ctx.candidate)
        expect(existsSync(join(ctx.worktree.path, 'artifact'))).toBe(false)
        testDirs.push(ctx.worktree.path)
        write(ctx.worktree.path, 'artifact', 'generated')
        const test = await check(ctx)
        return { ...test, output: 'feature.mjs\n' + test.output }
      },
      repair: async ctx => {
        expect(ctx).toMatchObject({ kind: 'tests', branch: b, relatedBranches: [b], attempt: 1 })
        expect(ctx.output).toContain('feature.mjs')
        expect(ctx.files).toContain('feature.mjs')
        expect(existsSync(join(ctx.worktree.path, 'artifact'))).toBe(false)
        write(ctx.worktree.path, 'feature.mjs', 'export const value = 2')
      },
      progress: e => phases.push(e.phase),
    })
    expect(result).toMatchObject({ status: 'passed', exitCode: 0, repairs: 1 })
    expect(result.diff).toContain('+export const value = 2')
    expect(new Set(testDirs).size).toBe(2)
    expect(phases).toEqual(['preparing', 'testing', 'repairing', 'retesting'])
    await baseline()
    expect(await git('show', b + ':feature.mjs')).toContain('value = 1')
    const proof = result.proof
    await expect(mergeSplitOrdered(dir, [b, other], { proof: JSON.parse(JSON.stringify(proof)) })).rejects.toMatchObject({ code: 'verification-required' })
    await expect(mergeSplitOrdered(dir, [other, b], { proof })).rejects.toMatchObject({ code: 'verification-stale' })
    await expect(mergeSplitBranch(dir, b, { proof })).rejects.toMatchObject({ code: 'verification-stale' })
    const merged = await mergeSplitOrdered(dir, [b, other], { proof })
    expect(merged.merged.map(row => row.branch)).toEqual([b, other])
    expect(await git('rev-parse', 'HEAD')).toBe(result.candidate)
    expect(await git('status', '--porcelain')).toBe('')
    expect(read(dir, 'feature.mjs')).toContain('value = 2')
    await expect(mergeSplitOrdered(dir, [b, other], { proof })).rejects.toMatchObject({ code: 'verification-required' })
  }, 20_000)

  it('coordinates real conflicts on the candidate, leaving the target and both sources intact until review', async () => {
    const a = await branch('first', 'export const value = 1')
    const b = await branch('second', 'export const value = 3')
    const seen: SplitVerifyProgress[] = []
    const r = await verifySplitCandidate(dir, [a, b], {
      progress: e => seen.push(e),
      repair: async ctx => {
        expect(ctx).toMatchObject({ kind: 'conflict', branch: b, relatedBranches: [a, b], files: ['feature.mjs'] })
        expect(ctx.diff).toContain('<<<<<<<')
        expect(read(ctx.worktree.path, 'feature.mjs')).toContain('>>>>>>>')
        await baseline()
        write(ctx.worktree.path, 'feature.mjs', 'export const value = 2')
      },
      run: check,
    })
    expect(r).toMatchObject({ status: 'passed', repairs: 1, exitCode: 0 })
    expect(seen.map(e => e.phase)).toEqual(['preparing', 'conflict', 'repairing', 'testing'])
    expect(seen.at(-1)?.diff).toContain('+export const value = 2')
    await baseline()
    const merged = await mergeSplitOrdered(dir, [a, b], { proof: r.proof })
    expect(merged.merged).toHaveLength(2)
    expect(await git('rev-parse', 'HEAD')).toBe(r.candidate)
    for (const source of [a, b]) expect(await git('merge-base', 'HEAD', source)).toBe(r.tips[source])
    expect(read(dir, 'feature.mjs')).toContain('value = 2')
  }, 15_000)

  it('keeps conflicting repairs out of the main branch if markers remain', async () => {
    const a = await branch('first', 'export const value = 1')
    const b = await branch('second', 'export const value = 3')
    const run = vi.fn(pass)
    const r = await verifySplitCandidate(dir, [a, b], {
      run, repair: async ctx => write(ctx.worktree.path, 'feature.mjs', '<<<<<<< unresolved\n=======\n>>>>>>> bad'),
    })
    expect(r.status).toBe('conflict')
    expect(r.error).toContain('markers')
    expect(r.proof).toBeUndefined()
    expect(r.recoveryPath && read(r.recoveryPath, 'feature.mjs')).toContain('unresolved')
    expect(run).not.toHaveBeenCalled()
    await baseline()
  })

  it('never stages a delete/modify conflict by accident when the writer leaves the file untouched', async () => {
    const a = await branch('edit', 'export const value = 2')
    const b = 'agent/split-deletion'
    await git('checkout', '-qb', b)
    await git('rm', '-q', 'feature.mjs')
    await git('commit', '-qm', 'delete')
    await git('checkout', '-q', 'main')
    const run = vi.fn(pass)
    const r = await verifySplitCandidate(dir, [a, b], { run, repair: async () => {} })
    expect(r.status).toBe('conflict')
    expect(r.files).toEqual(['feature.mjs'])
    expect(r.error).toContain('untouched')
    expect(r.proof).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
    await baseline()
  })

  it('does not let a failed repair rewrite the acceptance suite or stage unrelated files', async () => {
    const b = await branch('bad', 'export const value = 1')
    const run = vi.fn(check)
    const r = await verifySplitCandidate(dir, [b], {
      run, repair: async ctx => {
        write(ctx.worktree.path, 'feature.mjs', 'export const value = 2')
        write(ctx.worktree.path, 'feature.test.mjs', 'process.exit(0)')
      },
    })
    expect(r.status).toBe('error')
    expect(r.error).toContain('outside')
    expect(r.proof).toBeUndefined()
    expect(r.recoveryPath).toBeTruthy()
    expect(run).toHaveBeenCalledTimes(1)
    await baseline()
  })

  it('stops after the configured repair count and preserves the last unsuccessful revision', async () => {
    const b = await branch('wrong', 'export const value = 1')
    const run = vi.fn(check)
    const r = await verifySplitCandidate(dir, [b], {
      run, repair: async ctx => write(ctx.worktree.path, 'feature.mjs', 'export const value = 3'), maxRepairs: 1,
    })
    expect(r).toMatchObject({ status: 'failed', exitCode: 1, repairs: 1 })
    expect(r.proof).toBeUndefined()
    expect(r.recoveryPath && read(r.recoveryPath, 'feature.mjs')).toContain('value = 3')
    expect(run).toHaveBeenCalledTimes(2)
    await baseline()
  })

  it('caps even a direct caller at two repairs and three fresh test runs', async () => {
    const b = await branch('bounded', 'export const value = 1')
    const run = vi.fn(check)
    const r = await verifySplitCandidate(dir, [b], {
      run, maxRepairs: 99,
      repair: async ctx => write(ctx.worktree.path, 'feature.mjs', 'export const value = ' + (ctx.attempt + 2)),
    })
    expect(r).toMatchObject({ status: 'failed', exitCode: 1, repairs: 2 })
    expect(r.proof).toBeUndefined()
    expect(run).toHaveBeenCalledTimes(3)
    await baseline()
  })

  it('never repairs an infrastructure failure or a cancelled run', async () => {
    const b = await branch('src', 'export const value = 2')
    const repair = vi.fn(async () => {})
    const denied = await verifySplitCandidate(dir, [b], { run: async () => ({ exitCode: null, output: 'denied' }), repair })
    expect(denied.status).toBe('failed')
    const controller = new AbortController()
    const stopped = await verifySplitCandidate(dir, [b], {
      run: async () => { controller.abort(); return pass() }, repair, signal: controller.signal,
    })
    expect(stopped.status).toBe('stopped')
    expect(stopped.proof).toBeUndefined()
    const thrown = await verifySplitCandidate(dir, [b], { run: async () => { throw new Error('offline') }, repair })
    expect(thrown.error).toContain('offline')
    expect(thrown.proof).toBeUndefined()
    expect(repair).not.toHaveBeenCalled()
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
    await baseline()
  }, 15_000)

  it('rejects a test runner that changes tracked sources even if it returns zero', async () => {
    const b = await branch('src', 'export const value = 2')
    const r = await verifySplitCandidate(dir, [b], {
      run: async ctx => {
        write(ctx.worktree.path, 'feature.mjs', 'tampered')
        await expect(ctx.assertClean()).rejects.toMatchObject({ code: 'dirty' })
        return pass()
      },
    })
    expect(r.status).toBe('error')
    expect(r.proof).toBeUndefined()
    await baseline()
  })

  it('refuses a moved branch tip despite an edited result record', async () => {
    const b = await branch('src', 'export const value = 2')
    const r = await verifySplitCandidate(dir, [b], { run: pass })
    await git('branch', '-f', b, base)
    r.tips[b] = base
    await expect(mergeSplitBranch(dir, b, { proof: r.proof })).rejects.toMatchObject({ code: 'verification-stale' })
    await baseline()
  })

  it('refuses dirty checkout, target branch rename or base movement', async () => {
    const b = await branch('src', 'export const value = 2')
    const { proof } = await verifySplitCandidate(dir, [b], { run: pass })
    write(dir, 'feature.mjs', 'dirty')
    await expect(mergeSplitBranch(dir, b, { proof })).rejects.toMatchObject({ code: 'dirty-target' })
    expect(read(dir, 'feature.mjs')).toBe('dirty')
    await git('restore', 'feature.mjs')
    await git('branch', '-m', 'renamed')
    await expect(mergeSplitBranch(dir, b, { proof })).rejects.toMatchObject({ code: 'verification-stale' })
    await git('branch', '-m', 'main')
    await git('commit', '-qm', 'moved', '--allow-empty')
    await expect(mergeSplitBranch(dir, b, { proof })).rejects.toMatchObject({ code: 'verification-stale' })
    expect(read(dir, 'feature.mjs')).toContain('value = 0')
  })

  it('does not let the ordinary worktree action bypass verification of an active Split', async () => {
    const wt = await createWorktree(dir, { name: 'split-37fdaf34-e12' })
    write(wt.path, 'feature.mjs', 'pending')
    await expect(mergeWorktree(dir, wt.id, { commitPending: true })).rejects.toMatchObject({ code: 'verification-required' })
    expect(await git('rev-parse', wt.branch)).toBe(base)
    await baseline()
  })

  it('rejects hidden paths, tooling, tests and nested test sources for automatic repair', () => {
    for (const filename of ['../x.js', 'scripts/build.ts', '.github/code.js', 'tests/a.ts', 'test_price.py', 'tests.py', 'fixtures/example.py', 'foo.spec.ts', 'spec.go', 'x_test.go', 'src/AServiceTest.java', 'package.json', 'vite.config.ts', 'pnpm-lock.yaml', 'Makefile', '.ode/secret.ts']) {
      expect(isSplitRepairSource(filename), filename).toBe(false)
    }
    for (const filename of ['delivery.mjs', 'src/price.ts', 'lib/cost.py', 'server/calc.go']) expect(isSplitRepairSource(filename), filename).toBe(true)
  })
})
