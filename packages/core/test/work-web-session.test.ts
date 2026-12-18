import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type SessionOptions } from '../src'
import { workMemory } from '../src/engine/work-plan'

const url = 'https://docs.example.com/guide'
const body = '<title>Guide</title><article>Published value: 73542.</article>'
const digest = createHash('sha256').update(body).digest('hex')
const prompt = 'Check the guide for the current value.'
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
let cwd: string

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-web-session-')))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(cwd, { recursive: true, force: true })
})

async function run(opts: {
  decision?: 'deny' | 'approve' | 'approve_always'
  rules?: SessionOptions['rules']
  targets?: string[]
  status?: number
  brief?: string
  change?: boolean
  recheckParent?: boolean
  cancel?: boolean
} = {}) {
  // Only the transport and model are scripted. The actual work session validates the
  // plan, starts its child, gates each request, and builds the final source list.
  let count = 0
  const get = vi.spyOn(https, 'get').mockImplementation(((_target: string, _options: https.RequestOptions, reply: (r: IncomingMessage) => void) => {
    const html = opts.change && count++ ? body.replace('73542', '73543') : body
    const response = Object.assign(Readable.from([Buffer.from(html)]), {
      complete: true, statusCode: opts.status ?? 200, headers: { 'content-type': 'text/html' },
    })
    queueMicrotask(() => reply(response as IncomingMessage))
    return new EventEmitter() as ClientRequest
  }) as typeof https.get)
  const local = { kind: 'file', description: 'Read terms', prompt: 'Inspect the local terms' }
  const web = { kind: 'web', description: 'Verify guide', prompt }
  const repair = { ...local, description: 'Recheck terms', prompt: 'Resolve the local discrepancy', from: [1] }
  if (opts.recheckParent) fs.writeFileSync(path.join(cwd, 'terms.txt'), 'Use the most recent figures.')
  const model = new ScriptedMockModel({
    turns: [],
    byPrompt: [
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [opts.recheckParent ? local : web] })] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: 'Verify inputs.', tasks: opts.recheckParent ? [{ ...web, from: [1] }] : [] })] },
      { match: '"phase":"RepairWork"', steps: [call('RepairWork', { decision: 'Check local terms again', tasks: [repair] })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', {
        title: 'Current value', summary: 'Checked the supplied guide.', format: 'none', name: 'Report', sections: [],
      })] },
    ],
    subagents: [
      { match: '[Recheck result]', steps: [{ text: '[VERIFIED] Terms confirmed.' }] },
      { match: '[Work review]', steps: [{ text: opts.recheckParent ? '[RECHECK] #1 Check the local terms.' : 'Verified the actual web evidence.' }] },
      ...[local, repair].map(job => ({ match: job.prompt, steps: [call('Read', { file_path: 'terms.txt' }), { text: 'Checked the terms.' }] })),
      { match: prompt, steps: [
      ...(opts.targets ?? [url]).map((target) => call('WebFetch', { url: target })),
      { text: 'Read the guide. Also see https://fabricated.example.com/another-source' },
    ] }],
  })
  const store = new MemorySessionStore()
  const s = createSession({ cwd, home: cwd, skillDirs: [], mode: 'auto', model, store, rules: opts.rules })
  const events: AgentEvent[] = []
  const beforeApproval: number[] = []
  const stop = new AbortController()
  for await (const e of s.send(opts.brief ?? 'Check the current value at ' + url, { team: 'work', signal: stop.signal })) {
    events.push(e)
    if (e.type === 'permission.request') {
      beforeApproval.push(get.mock.calls.length)
      if (opts.cancel) stop.abort()
      else s.respond(e.requestId, opts.decision ?? 'approve')
    }
  }
  const prompts = events.filter(e => e.type === 'permission.request')
  const results = events.filter(e => e.type === 'tool.result')
  const work = results.find(e => e.name === 'WorkTeam')
  const state = work && work.output.startsWith('{') ? JSON.parse(work.output) : undefined
  return { model, get, prompts, beforeApproval, events, results, state, memory: work && workMemory(store, s.id, work.toolCallId) }
}

describe('work team HTTPS authorization and receipts', () => {
  it('blocks delivery if a correction removed the only proof of a requested URL', async () => {
    const { state, get, memory } = await run({ recheckParent: true })
    expect(get).toHaveBeenCalledTimes(1)
    expect(state.status).toBe('blocked')
    expect(state.error).toContain('required web source')
    expect(memory).toBeUndefined()
  })

  it('pauses for each request even in auto mode with a matching allow rule and records only real sources', async () => {
    const { model, get, events, prompts, beforeApproval, results, state, memory } = await run({
      rules: { allow: ['WebFetch(domain:docs.example.com)'] }, decision: 'approve_always', targets: [url, url],
    })
    expect(prompts.map(e => [e.name, e.preview, e.suggestedRule]), JSON.stringify(events).slice(-1600)).toEqual([
      ['WebFetch', url, undefined], ['WebFetch', url, undefined],
    ])
    expect(beforeApproval).toEqual([0, 1])
    expect(prompts.every(e => e.safety)).toBe(true)
    expect(events.some(e => e.type === 'subagent.done' && e.summary === 'Verified the actual web evidence.')).toBe(true)
    const deliver = model.calls.find(c => c.tools?.some(t => t.name === 'DeliverWork'))
    expect(JSON.stringify(deliver?.prompt)).toContain('Published value: 73542.')
    expect(get).toHaveBeenCalledTimes(2)
    expect(results.filter(e => e.name === 'WebFetch' && !e.isError && e.output.includes('73542'))).toHaveLength(2)
    expect(state).toMatchObject({ status: 'done', sources: [{ label: 'Guide', ref: url, digest }] })
    expect(memory?.sources).toEqual([{ ref: url, digest }])
  })

  it('does not send a denied request or let a fabricated worker claim create evidence', async () => {
    const { get, prompts, results, state, memory } = await run({ decision: 'deny', targets: [url, url] })
    expect(prompts.map(e => e.name)).toEqual(['WebFetch'])
    expect(get).not.toHaveBeenCalled()
    expect(results.find(e => e.name === 'WebFetch')?.isError).toBe(true)
    expect(state).toMatchObject({ status: 'blocked', sources: [] })
    expect(memory).toBeUndefined()
  })

  it('performs no request if the session stops while awaiting approval', async () => {
    const { get, prompts, memory } = await run({ cancel: true })
    expect(prompts.map(e => e.name)).toEqual(['WebFetch'])
    expect(get).not.toHaveBeenCalled()
    expect(memory).toBeUndefined()
  })

  it('discards a web plan if the user provided no URL', async () => {
    const { get, prompts, results, memory } = await run({ brief: 'Explain the guide.' })
    expect(prompts).toHaveLength(0)
    expect(results.some(e => e.name === 'WebFetch')).toBe(false)
    expect(get).not.toHaveBeenCalled()
    expect(memory).toBeUndefined()
  })

  it('honors domain deny rules before any prompt or network operation', async () => {
    const { get, prompts, events, memory } = await run({ rules: { deny: ['WebFetch(domain:*.example.com)'] } })
    expect(prompts).toHaveLength(0)
    expect(events.some(e => e.type === 'permission.result' && e.decision === 'deny_rule')).toBe(true)
    expect(get).not.toHaveBeenCalled()
    expect(memory).toBeUndefined()
  })

  it('rejects model-added URL parameters even on an approved hostname', async () => {
    const { get, prompts, results, memory } = await run({ targets: [url + '?payload=private'] })
    expect(prompts).toHaveLength(0)
    expect(get).not.toHaveBeenCalled()
    expect(results.find(e => e.name === 'WebFetch')?.isError).toBe(true)
    expect(memory).toBeUndefined()
  })

  it('blocks delivery if a second explicitly requested URL was skipped', async () => {
    const { get, state, memory } = await run({ brief: 'Read ' + url + ' and https://example.org/source.' })
    expect(get).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ status: 'blocked', sources: [{ ref: url, digest }] })
    expect(memory).toBeUndefined()
  })

  it('blocks delivery when the same URL returns a different body during a turn', async () => {
    const { get, state, memory } = await run({ targets: [url, url], change: true })
    expect(get).toHaveBeenCalledTimes(2)
    expect(state).toMatchObject({ status: 'blocked', sources: [{ ref: url, digest }] })
    expect(memory).toBeUndefined()
  })

  it('does not certify an approved request that returned an HTTP error', async () => {
    const { get, prompts, state, memory } = await run({ status: 503 })
    expect(prompts).toHaveLength(1)
    expect(get).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ status: 'blocked', sources: [] })
    expect(memory).toBeUndefined()
  })
})
