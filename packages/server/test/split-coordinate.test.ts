import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type SplitRepairContext, type MockStep } from '@ode/core'
import { LiveSession } from '../src/live-session'
import { coordinateSplitRepair, type SplitRepairEvent } from '../src/split-coordinate'
import { retryScopes, type RetryChildDeps } from '../src/split-retry-child'

const owners = ['one', 'two'].map((s, i) => ({
  branch: 'agent/split-' + s, description: s, taskId: 'split:' + i, prompt: 'private brief for ' + s, subagent_type: 'build',
}))
const branches = owners.map(o => o.branch)
const before = '<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> peer\n'
const after = 'export const resolved = true\n'
const fixes: MockStep[] = [
  { toolCalls: [{ name: 'Read', input: { file_path: 'quote.mjs' } }] },
  { toolCalls: [{ name: 'Write', input: { file_path: 'quote.mjs', content: after } }] },
  { text: 'Preserved both changes.' },
]
let home: string, checkout: string
const file = () => path.join(checkout, 'quote.mjs')
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-coord-')))
  checkout = path.join(home, 'checkout')
  fs.mkdirSync(checkout)
  fs.writeFileSync(file(), before)
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

function setup(opts: {
  handoff?: string; write?: MockStep[]; stop?: boolean; deny?: boolean; denyRule?: boolean; blockModel?: string
  planAfterConsult?: boolean; locale?: string
} = {}) {
  const model = new ScriptedMockModel({
    turns: [], subagents: [
      { match: '[Split consult]', steps: [{ text: 'Preserve the public interface.' }] },
      { match: '[Split coordinate]', steps: [{ text: opts.handoff ?? '{"owner":2,"plan":"Keep both behaviours."}' }] },
      { match: '[Split repair]', steps: opts.write ?? fixes },
    ],
  }, { chunkDelayMs: 0 })
  const store = new MemorySessionStore()
  const parent = new LiveSession('parent', 'mock', 'lead', 'default', home)
  parent.session = createSession({ cwd: home, home, model, store, sessionId: parent.id, skillDirs: [],
    ...(opts.denyRule ? { rules: { deny: ['Write'] } } : {}) })
  for (const o of owners) store.create({ id: 'author-' + o.description, parentId: parent.id, parentToolCallId: o.taskId,
    agentRole: 'build', cwd: home, model: 'mock/' + o.description, createdAt: new Date().toISOString() })
  const children: LiveSession[] = []
  const events: SplitRepairEvent[] = []
  const asks: string[] = []
  const controller = new AbortController()
  const d: RetryChildDeps = {
    store, ensureSession: async l => l.session!, getUiLocale: () => opts.locale,
    async openSession(body, meta, prepare) {
      const child = new LiveSession('child-' + children.length, 'mock', body.model!, 'default', body.cwd!)
      prepare(child)
      const scoped = retryScopes.get(child)!
      expect(scoped.cwd).toBe(home)
      child.session = createSession({ model, home, cwd: body.cwd!, sessionId: child.id, store, skillDirs: [], ...scoped.options })
      store.updateMeta(child.id, meta)
      children.push(child)
      return { l: child }
    },
    spendRefusal(_, child) { return child.model === opts.blockModel ? new Response(null, { status: 402 }) : undefined },
    async runTurn(child, text) {
      child.controller = new AbortController()
      for await (const e of child.session!.send(text, { signal: child.controller.signal })) {
        child.emit(e)
        if (e.type === 'permission.request') {
          asks.push(e.name)
          if (opts.stop) controller.abort()
          else child.session!.respond(e.requestId, opts.deny ? 'deny' : 'approve')
        }
        if (e.type === 'message.done') child.lastAnswer = e.text
        if (e.type === 'done') {
          if (opts.planAfterConsult && text.startsWith('[Split consult]')) parent.mode = 'plan'
          return e.reason
        }
      }
    },
  }
  const context: SplitRepairContext = {
    kind: 'conflict', candidate: 'base', branch: branches[1]!, branches, relatedBranches: branches, attempt: 1, files: ['quote.mjs'],
    output: 'TOKEN_SECRET=very-secret-api-value', signal: controller.signal,
    worktree: {
      path: checkout, root: home, branch: 'agent/split-check-id', base: 'main', baseSha: 'base', createdAt: '',
      id: 'check-id', ahead: 0, behind: 0, dirty: 1, mergedUp: false, missing: false, commits: [],
    },
  }
  const run = () => coordinateSplitRepair(d, parent, context, owners, controller, e => events.push(e))
  return { parent, context, run, children, events, asks, model, controller }
}

describe('Split coordination and repair', () => {
  it('consults both owners before the main model assigns exactly one writer and gates its edit', async () => {
    const { run, children, events, asks, model } = setup()
    await run()
    expect(children.map(l => l.model)).toEqual(['two', 'one', 'lead', 'one'])
    for (const child of children.slice(0, -1)) expect(child.session!.tools.list().map(t => t.name)).toEqual(['Read'])
    expect(children.at(-1)!.session!.tools.list().map(t => t.name).sort()).toEqual(['Edit', 'Read', 'Write'])
    expect(asks).toEqual(['Write'])
    expect(events.some(e => e.message?.includes('Keep both behaviours.'))).toBe(true)
    expect(events.some(e => e.status === 'awaiting_tool' && e.branch === owners[0]!.branch)).toBe(true)
    const plan = JSON.stringify(model.calls[2]!.prompt)
    expect(plan).toContain('Preserve the public interface.')
    expect(plan).not.toContain('very-secret-api-value')
    expect(JSON.stringify(events)).not.toContain('private brief')
    expect(JSON.stringify(model.calls[3]!.prompt)).toContain('Keep both behaviours.')
    expect(fs.readFileSync(file(), 'utf8')).toBe(after)
    expect(children.every(c => c.listeners.size === 0)).toBe(true)
  })

  it('forwards actual test output to the responsible author, without admitting a different branch', async () => {
    const { run, context, children, model } = setup({ handoff: '{"owner":1,"plan":"Repair boundary"}' })
    context.kind = 'tests'
    context.relatedBranches = [branches[1]!]
    context.output = 'quote.mjs: actual 3, expected 4'
    await run()
    expect(children.map(l => l.model)).toEqual(['two', 'lead', 'two'])
    expect(JSON.stringify(model.calls[2]!.prompt)).toContain('actual 3, expected 4')
  })

  it.each(['{"owner":3,"plan":"write"}', 'OK', '{"owner":1,"plan":"write","command":"push"}'])('declines an invalid assignment %s', async handoff => {
    const { run, children, asks } = setup({ handoff })
    await expect(run()).rejects.toThrow('valid owner')
    expect(asks).toEqual([])
    expect(children).toHaveLength(3)
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
  })

  it.each([{ deny: true }, { denyRule: true }, { stop: true }])('preserves the file on refusal or cancellation %o', async opts => {
    const { run, asks } = setup(opts)
    await expect(run()).rejects.toThrow()
    expect(asks).toEqual('denyRule' in opts ? [] : ['Write'])
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
  })

  it('does not accept a completion claim without a source edit', async () => {
    const { run } = setup({ write: [{ text: 'Tests: passed' }] })
    await expect(run()).rejects.toThrow('no successful source edit')
  })

  it('never grants write access to tooling or to paths reached via a symlink', async () => {
    const { run, asks, context } = setup()
    context.kind = 'tests'
    const outside = path.join(home, 'other.mjs')
    fs.writeFileSync(outside, before)
    fs.unlinkSync(file())
    fs.symlinkSync(outside, file())
    await expect(run()).rejects.toThrow('no successful source edit')
    expect(asks).toEqual([])
    expect(fs.readFileSync(outside, 'utf8')).toBe(before)
    context.files = ['quote.test.mjs', 'tests/quote.mjs', 'package.json', '.git/config']
    await expect(run()).rejects.toThrow('manual review')
  })

  it('honours a hard spend stop even when the first author was allowed to run', async () => {
    const { run, children, asks, model } = setup({ blockModel: 'lead' })
    await expect(run()).rejects.toThrow('Spending limit')
    expect(children).toHaveLength(3)
    expect(model.calls).toHaveLength(2)
    expect(asks).toEqual([])
  })

  it('localizes activity and stops at the next handoff if the parent switches to plan mode', async () => {
    const { run, children, asks, events } = setup({ planAfterConsult: true, locale: 'zh-CN' })
    await expect(run()).rejects.toThrow('plan mode')
    expect(children).toHaveLength(1)
    expect(asks).toEqual([])
    expect(events[0]?.message).toContain('复核')
  })

  it('rejects an unrelated author and a parent in plan mode before any model call', async () => {
    const { run, parent, context, children } = setup()
    context.relatedBranches = ['agent/unrelated']
    await expect(run()).rejects.toThrow('identify')
    parent.mode = 'plan'
    await expect(run()).rejects.toThrow('plan mode')
    expect(children).toHaveLength(0)
  })
})
