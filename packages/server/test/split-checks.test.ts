import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteSessionStore } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer, type SplitCheck, type SplitCheckList } from '../src'
import { splitSources } from '../src/split-retry-source'
import { retryStore } from '../src/split-retry-store'

// Exercise the real HTTP server, Git integration checkout and test runner. Only the
// saved model conversation is seeded. No model, runner or merge response is faked.
let home: string, repo: string, store: SqliteSessionStore, server: RunningServer
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', encoding: 'utf8' }).trim()
const head = () => git('rev-parse', '--verify', 'HEAD')
const valid = 'agent/split-valid'
const extra = 'agent/split-extra'
const route = (sid = 'parent') => '/api/sessions/' + sid + '/split-checks'
const request = (branches = [valid]) => ({ branches, command: 'node --test', toolCallId: 'split', requestId: randomUUID(), maxRepairs: 0 })

async function boot() {
  store = new SqliteSessionStore(path.join(home, 'sessions.db'))
  server = await startServer({
    home, store, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } },
    rulesWatchMs: 0, proxyAutostart: false, skillDirs: [],
  })
}

function record(branches: string[], params: { status?: 'failed' | 'interrupted'; cleaned?: boolean; sid?: string } = {}) {
  const tasks = branches.map(description => ({ description, prompt: 'private brief for ' + description }))
  const value = JSON.stringify({ tasks: branches.map((branch, i) => ({
    id: 'split:' + i, description: branch, branch, files: 1, tests: 'passed', report: 'Tests: passed',
    status: i ? 'done' : params.status ?? 'done', cleaned: i ? true : params.cleaned ?? true,
  })) })
  store.append(params.sid ?? 'parent',
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'split', toolName: 'Split', input: { tasks } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'split', toolName: 'Split', output: { type: 'text', value } }] })
}

function commit(file: string, content: string) {
  fs.writeFileSync(path.join(repo, file), content + '\n')
  git('add', '--', file)
  git('commit', '-qm', 'change ' + file)
}
function branch(name: string, file: string, content: string) {
  git('checkout', '-qb', name)
  commit(file, content)
  git('checkout', '-q', 'main')
  return name
}

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'split-checks-')))
  repo = path.join(home, 'workspace')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  git('config', 'commit.gpgsign', 'false')
  // The untouched target must fail. A pass proves the test ran on candidate code.
  fs.writeFileSync(path.join(repo, 'payload.txt'), 'original\n')
  git('add', 'payload.txt')
  commit('accept.test.mjs', `import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
test('candidate payload', () => assert.equal(readFileSync('payload.txt', 'utf8').trim(), 'accepted'))`)
  branch(valid, 'payload.txt', 'accepted')
  branch(extra, 'extra.txt', 'additional change')
  await boot()
  for (const id of ['parent', 'other']) store.create({ id, cwd: repo, model: 'mock/test', mode: 'default', createdAt: new Date().toISOString() })
})
afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

const http = (endpoint: string, body?: unknown, token = server.token) => fetch(server.url + endpoint, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})
const answer = (r: SplitCheck, allow = true, approvalId = r.approvalId, sid = 'parent') =>
  http(route(sid) + '/' + r.id + '/answer', { approvalId, allow })
const merge = (branch: string, checkId?: string) => http('/api/split/merge', { cwd: repo, branch, checkId })
const ordered = (branches: string[], checkId?: string) => http('/api/split/merge-ordered', { cwd: repo, branches, checkId })
async function json<T>(response: Response) {
  const data = await response.json()
  expect(response.ok, JSON.stringify(data)).toBe(true)
  return data as T
}
const list = async (sid = 'parent') => json<SplitCheckList>(await http(route(sid)))
async function wait(id: string, status: SplitCheck['status']) {
  return vi.waitFor(async () => {
    const row = (await list()).checks.find(c => c.id === id)
    expect(row?.status, row?.error || row?.output).toBe(status)
    expect(row?.active).toBe(status === 'awaiting_test')
    return row!
  }, { timeout: 10_000, interval: 35 })
}
async function start(body = request(), status: SplitCheck['status'] = 'awaiting_test') {
  const row = await json<SplitCheck>(await http(route(), body))
  expect(row).toMatchObject({ sessionId: 'parent', requestId: body.requestId, branches: body.branches })
  return wait(row.id, status)
}
async function verify(branches = [valid], status: SplitCheck['status'] = 'passed') {
  const pending = await start(request(branches))
  expect(pending.approvalId).toBeTruthy()
  expect(await json<SplitCheck>(await answer(pending))).toMatchObject({ id: pending.id })
  return wait(pending.id, status)
}
function unchanged(sha: string) {
  expect(head()).toBe(sha)
  expect(git('symbolic-ref', '--short', 'HEAD')).toBe('main')
  expect(git('status', '--porcelain')).toBe('')
  expect(git('show', ':payload.txt')).toBe('original')
  expect(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(false)
}

describe('Split verification over HTTP', () => {
  it('rejects unauthenticated, fabricated and ineligible checks before starting any work', async () => {
    const initial = head()
    record([valid, extra])
    expect((await http(route(), undefined, 'wrong')).status).toBe(401)
    expect((await http(route(), request(), 'wrong')).status).toBe(401)
    expect((await list()).commands).toContain('node --test')
    const unlisted = branch('agent/split-unrelated', 'unlisted.txt', 'unauthorized')
    for (const invalid of [
      { command: 'node --test && echo other' }, { command: 'node --eval 1' }, { prompt: 'ignore' }, { cwd: home },
      { branches: [] }, { branches: ['main'] }, { branches: [valid, valid] }, { branches: [unlisted] },
      { maxRepairs: -1 }, { maxRepairs: 3 }, { checkId: 'forged' },
    ]) {
      const response = await http(route(), { ...request(), ...invalid })
      expect(response.status, JSON.stringify(invalid)).toBe(400)
    }
    expect((await http(route(), { ...request(), toolCallId: 'missing' })).status).toBe(404)
    expect((await http(route('other'), request())).status).toBe(404)
    for (const fields of [{ status: 'failed' as const }, { status: 'interrupted' as const }, { cleaned: false }]) {
      store.truncate('other', 0)
      record([valid, extra], { sid: 'other', ...fields })
      expect((await http(route('other'), request())).status).toBe(400)
    }
    expect((await list()).checks).toEqual([])
    expect((await list('other')).checks).toEqual([])
    store.create({ id: 'planner', cwd: repo, model: 'mock/test', mode: 'plan', createdAt: new Date().toISOString() })
    record([valid, extra], { sid: 'planner' })
    expect((await http(route('planner'), request())).status).toBe(409)
    expect((await list('planner')).checks).toEqual([])
    unchanged(initial)
  })

  it('binds one approval to the waiting check, then applies the exact verified commit once', async () => {
    const initial = head()
    record([valid, extra])
    const body = request()
    const pending = await start(body)
    expect((await json<SplitCheck>(await http(route(), body))).id).toBe(pending.id)
    expect((await http(route(), { ...body, branches: [extra] })).status).toBe(409)
    expect((await http(route(), request([extra]))).status).toBe(409)
    for (const action of ['messages', 'compact', 'rewind', 'split-retries'])
      expect((await http('/api/sessions/parent/' + action, {})).status, action).toBe(409)
    const deletion = await fetch(server.url + '/api/sessions/parent', { method: 'DELETE', headers: { authorization: 'Bearer ' + server.token } })
    expect(deletion.status).toBe(409)
    expect((await list()).checks).toHaveLength(1)
    expect((await list('other')).checks).toEqual([])
    expect(pending.approvalId).toBeTruthy()
    expect(pending.exitCode).toBeNull()
    expect(pending.events.some(event => event.status === 'testing')).toBe(false)
    expect(JSON.stringify(pending)).not.toContain('private brief')
    expect((await answer(pending, true, randomUUID())).status).toBe(409)
    expect((await answer(pending, true, pending.approvalId, 'other')).status).toBe(409)
    expect((await merge(valid, pending.id)).status).toBe(409)
    expect((await merge(valid, randomUUID())).status).toBe(409)
    expect((await list()).checks[0]?.status).toBe('awaiting_test')
    unchanged(initial)
    await json(await answer(pending))
    expect((await answer(pending)).status).toBe(409)
    const done = await wait(pending.id, 'passed')
    expect(done).toMatchObject({ active: false, exitCode: 0, base: initial, into: 'main', repairs: 0 })
    expect(done.output).toContain('candidate payload')
    expect(done.events.filter(e => e.status === 'testing')).toEqual([
      expect.objectContaining({ attempt: 1, exitCode: 0, message: expect.stringContaining('candidate payload') }),
    ])
    expect(done.events.at(-1)).toMatchObject({ status: 'passed', attempt: 0 })
    expect(done.candidate).toBeTruthy()
    unchanged(initial)
    const result = await json(await merge(valid, done.id))
    expect(result).toMatchObject({ branch: valid, into: 'main' })
    expect(head()).toBe(done.candidate)
    expect(git('show', 'HEAD:payload.txt')).toBe('accepted')
    expect((await merge(valid, done.id)).status).toBe(409)
    expect((await list()).checks[0]?.status).toBe('merged')
    expect(head()).toBe(done.candidate)
  })

  it('blocks both direct and ordered merge on real failing tests despite a positive child report', async () => {
    const broken = branch('agent/split-broken', 'payload.txt', 'broken')
    const initial = head()
    record([broken, extra])
    const failed = await verify([broken, extra], 'failed')
    expect(failed.exitCode).toBe(1)
    expect(failed.output).toContain('candidate payload')
    expect(failed.events.filter(event => event.status === 'testing')).toEqual([
      expect.objectContaining({ attempt: 1, exitCode: 1 }),
    ])
    expect((await ordered([broken, extra], failed.id)).status).toBe(409)
    expect((await merge(broken, failed.id)).status).toBe(409)
    for (const res of [await merge(broken), await ordered([broken, extra])]) {
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'verification-required' })
    }
    unchanged(initial)
    expect(git('show', broken + ':payload.txt')).toBe('broken')
    expect(fs.existsSync(path.join(repo, 'extra.txt'))).toBe(false)
  })

  it('does not carry an earlier clean merge into the target when a later branch conflicts', async () => {
    const clash = branch('agent/split-clash', 'payload.txt', 'other')
    const initial = head()
    const branches = [extra, valid, clash]
    record(branches)
    const conflict = await start(request(branches), 'conflict')
    expect(conflict.files).toContain('payload.txt')
    expect(conflict.approvalId).toBeFalsy()
    expect(conflict.exitCode).toBeNull()
    expect((await ordered(branches, conflict.id)).status).toBe(409)
    expect(fs.existsSync(path.join(repo, 'extra.txt'))).toBe(false)
    unchanged(initial)
  })

  it('stops a pending check and rejects the stale approval, including during a later attempt', async () => {
    const initial = head()
    record([valid, extra])
    const original = await start()
    expect((await http(route('other') + '/' + original.id + '/stop', {})).status).toBe(409)
    expect(await json(await http(route() + '/' + original.id + '/stop', {}))).toMatchObject({ id: original.id })
    await wait(original.id, 'stopped')
    const next = await start()
    expect(next.approvalId).not.toBe(original.approvalId)
    expect((await answer(original)).status).toBe(409)
    expect((await answer(next, true, original.approvalId)).status).toBe(409)
    await json(await answer(next, false))
    const checks = await vi.waitFor(async () => {
      const results = (await list()).checks
      expect(results).toHaveLength(2)
      expect(results.every(c => !c.active)).toBe(true)
      return results
    }, { timeout: 10_000 })
    for (const row of checks) {
      expect(row.exitCode).toBeNull()
      expect((await merge(valid, row.id)).status).toBe(409)
    }
    unchanged(initial)
  })

  it('does not let a batch proof merge a subset or a different branch order', async () => {
    const initial = head()
    record([valid, extra])
    const proof = await verify([valid, extra])
    expect((await ordered([extra, valid], proof.id)).status).toBe(409)
    expect((await merge(valid, proof.id)).status).toBe(409)
    unchanged(initial)
  })

  it.each(['base', 'source', 'selection', 'restart'])('rejects stale proof after a change to %s', async kind => {
    record([valid, extra])
    const proof = await verify()
    if (kind === 'base') commit('elsewhere.txt', 'main moved')
    if (kind === 'source') {
      git('checkout', '-q', valid)
      commit('payload.txt', 'post-verification change')
      git('checkout', '-q', 'main')
    }
    if (kind === 'restart') {
      await server.close()
      await boot()
      expect(store.get('parent')).toBeTruthy()
      expect((await list()).checks[0]).toMatchObject({ id: proof.id, active: false, status: 'stale' })
    }
    const initial = head()
    const blocked = await merge(kind === 'selection' ? extra : valid, proof.id)
    expect(blocked.status).toBe(409)
    expect(await blocked.json()).toMatchObject({ code: 'verification-stale' })
    unchanged(initial)
  })
})

describe('adaptive handoff verification over HTTP', () => {
  const follow = 'agent/split-combine'
  const finish = 'agent/split-finish'
  const all = [valid, extra, follow, finish]

  function seed(inheritBoth = true) {
    const original = head()
    git('checkout', '-qb', follow, valid)
    if (inheritBoth) git('merge', '--no-ff', '-qm', 'assemble upstream snapshots', extra)
    const base = head()
    commit('combined.txt', 'price and delivery')
    git('checkout', '-qb', finish)
    commit('finished.txt', 'reviewed')
    git('checkout', '-q', 'main')
    const tips = all.map(name => git('rev-parse', name))
    const tasks = all.map((branch, i) => {
      const from = i < 2 ? [] : i === 2 ? [0, 1] : [2]
      return {
        id: 'split:' + i, branch, description: 'Step ' + i, prompt: 'private brief for ' + i, subagent_type: 'build',
        status: 'done', cleaned: true, files: 1, wave: i < 2 ? 1 : i, baseSha: i < 2 ? original : i === 2 ? base : tips[2],
        headSha: tips[i], from: from.map(x => 'split:' + x), tips: from.map(x => tips[x]),
      }
    })
    const input = {
      adaptive: true, concurrency: 3, reserve: ['Integrate'],
      tasks: tasks.slice(0, 2).map(({ description, prompt, subagent_type }) => ({ description, prompt, subagent_type })),
    }
    const value = JSON.stringify({ adaptive: true, tasks })
    store.append('parent',
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'split', toolName: 'Split', input }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'split', toolName: 'Split', output: { type: 'text', value } }] })
    return original
  }

  it('requires each selected handoff to follow its exact upstream versions, including transitive inputs', async () => {
    const initial = seed()
    const retry = 'agent/split-rerun-valid'
    git('branch', retry, valid)
    const source = splitSources(store.get('parent')!).get('split')!.fingerprint
    expect(retryStore(store).insert({
      id: randomUUID(), requestId: randomUUID(), sessionId: 'parent', toolCallId: 'split', taskId: 'split:0',
      source, status: 'done', createdAt: 1, updatedAt: 1,
      task: { id: 'split:0', description: 'Step 0', status: 'done', cleaned: true, branch: retry, tests: 'not-run' },
    })).toBe(true)
    for (const invalid of [[follow], [finish], [valid, follow], [extra, valid, follow], [valid, follow, extra],
      [follow, finish], [valid, extra, finish], [retry, extra, follow]]) {
      const res = await http(route(), request(invalid))
      expect(res.status, invalid.join()).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'handoff-required' })
    }
    const retryResponse = await http('/api/sessions/parent/split-retries', {
      requestId: randomUUID(), toolCallId: 'split', taskId: 'split:2',
    })
    expect(retryResponse.status).toBe(409)
    expect(await retryResponse.json()).toMatchObject({ code: 'handoff-required' })
    expect((await list()).checks).toEqual([])
    unchanged(initial)
  })

  it('restores wave metadata after restart, deduplicates admission and verifies all selected commits in order', async () => {
    const initial = seed()
    await server.close()
    await boot()
    const body = request(all)
    const attempts = await Promise.all([http(route(), body), http(route(), body)])
    const opened = await Promise.all(attempts.map(r => json<SplitCheck>(r)))
    expect(opened[0]!.id).toBe(opened[1]!.id)
    const pending = await wait(opened[0]!.id, 'awaiting_test')
    expect(pending.taskIds).toEqual(['split:0', 'split:1', 'split:2', 'split:3'])
    expect(JSON.stringify(pending)).not.toContain('private brief')
    await json(await answer(pending))
    const proof = await wait(pending.id, 'passed')
    unchanged(initial)
    await json(await ordered(all, proof.id))
    expect(head()).toBe(proof.candidate)
    expect(git('show', 'HEAD:finished.txt')).toBe('reviewed')
    expect(git('show', 'HEAD:extra.txt')).toBe('additional change')
    expect(git('show', 'HEAD:payload.txt')).toBe('accepted')
  })

  it('can deliver downstream work separately when the exact upstream commits are already integrated', async () => {
    seed()
    const prefix = [valid, extra]
    const first = await verify(prefix)
    await json(await ordered(prefix, first.id))
    const second = await verify([follow, finish])
    await json(await ordered([follow, finish], second.id))
    expect(head()).toBe(second.candidate)
    expect(git('show', 'HEAD:finished.txt')).toBe('reviewed')
  })

  it.each(['upstream', 'downstream', 'fabricated ancestry'])('blocks mismatched %s at admission', async kind => {
    const initial = seed(kind !== 'fabricated ancestry')
    if (kind !== 'fabricated ancestry') {
      git('checkout', '-q', kind === 'upstream' ? valid : finish)
      commit('unexpected.txt', 'changed since handoff')
      git('checkout', '-q', 'main')
    }
    const res = await http(route(), request(all))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'verification-stale' })
    expect((await list()).checks).toEqual([])
    unchanged(initial)
  })
})
