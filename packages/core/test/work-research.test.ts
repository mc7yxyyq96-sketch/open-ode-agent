import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWebPage, parseWebResults } from '../../../apps/desktop/src/renderer/src/lib/web-results'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type SessionOptions } from '../src'
import { createWorkResearch } from '../src/tools/work-research'
import { createWorkWeb } from '../src/tools/work-web'
import type { ToolContext } from '../src/tools/types'

const ctx: ToolContext = { cwd: process.cwd(), readFiles: new Set() }
const query = 'public guide'
const searchUrl = 'https://html.duckduckgo.com/html/?q=public+guide'
const root = 'https://docs.example.org'
const guide = root + '/guide'
const supplement = root + '/fees?lang=en'
const jump = '//duckduckgo.com/l/?uddg=' + encodeURIComponent(guide) + '&amp;rut=abc'
const hit = (url: string, title = 'Public guide') => '<a class="result__a important" href="' + url + '">' + title + '</a>'
const results = [
  hit(jump, 'Public <b>guide</b>'), '<a class="result__snippet" href="' + jump + '">Find &amp; compare</a>',
  hit(guide), hit(root + '/other', 'Other page'),
].join('')
const body = [
  '<title>Current guide</title>', '<script>fetch("/tracking")</script>',
  '<base href="https://example.net/"><p>Published 2026.</p><a href="/fees?lang=en">Delivery <b>fees</b></a>',
  '<p>' + '文'.repeat(12000) + 'Item (3) costs $18. 有效。</p>',
].join('')
const pages = {
  [searchUrl]: results,
  [guide]: body,
  [supplement]: '<title>Delivery</title><p>Fee is 6.</p><a href="/extra">Extra</a>',
}
let tmp: string | undefined
afterEach(() => {
  vi.restoreAllMocks()
  if (tmp) fs.rmSync(tmp, { force: true, recursive: true })
  tmp = undefined
})

function network(mocks: Record<string, string> = pages) {
  return vi.spyOn(https, 'get').mockImplementation(((target: string, _opts: https.RequestOptions, reply: (res: IncomingMessage) => void) => {
    const html = mocks[target]
    const response = Object.assign(Readable.from([Buffer.from(html ?? 'Unexpected URL')]), {
      statusCode: html ? 200 : 404, complete: true, headers: { 'content-type': 'text/html' },
    })
    queueMicrotask(() => reply(response as IncomingMessage))
    return new EventEmitter() as ClientRequest
  }) as typeof https.get)
}

function setup(mocks?: Record<string, string>, urls?: readonly string[]) {
  const request = network(mocks)
  const receipt = vi.fn()
  const [search, fetch, find, read] = createWorkResearch(receipt, urls)
  return { request, receipt, search, fetch, find, read }
}

describe('explicit public research', () => {
  it('consumes only result anchors, normalizes wrappers locally, renders the output, and waits for an opened page to issue a receipt', async () => {
    const { search, fetch, receipt, request } = setup()
    expect(search.source).toBe('work-web')
    expect(search.subject({ query }, ctx)).toEqual({ tool: 'WebSearch', host: 'html.duckduckgo.com', kind: 'exec' })
    expect(await search.preview?.({ query }, ctx)).toContain(query)
    expect(fetch.inputSchema.safeParse({ url: guide }).success).toBe(false)
    const list = await search.execute({ query, limit: 1 }, ctx)
    expect(parseWebResults(list.output)).toEqual({
      engine: 'DuckDuckGo', count: 1, results: [{ title: 'Public guide', url: guide, site: 'docs.example.org', snippet: 'Find & compare' }],
    })
    expect(receipt).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledExactlyOnceWith(searchUrl, expect.objectContaining({ lookup: expect.any(Function), agent: false, rejectUnauthorized: true }), expect.any(Function))
    for (const input of [{ url: root + '/other' }, { url: guide + '?payload=1' }, { url: guide, method: 'POST' }]) {
      expect(fetch.inputSchema.safeParse(input).success).toBe(false)
      expect((await fetch.execute(input, ctx)).isError).toBe(true)
    }
    expect(request).toHaveBeenCalledTimes(1)
    const page = await fetch.execute({ url: guide }, ctx)
    expect(parseWebPage(page.output)).toMatchObject({ url: guide, title: 'Current guide', from: 0, to: 12000 })
    expect(page.output).toContain(supplement)
    expect(page.output).not.toContain('/tracking')
    expect(receipt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: guide, digest: createHash('sha256').update(body).digest('hex') }))
    expect(request.mock.calls.map(c => c[0])).toEqual([searchUrl, guide])
  })

  it('allows a single same-site hop, returns to an older cached page and locates a literal phrase past the initial window', async () => {
    const { search, fetch, find, read, receipt, request } = setup()
    expect(find.source).toBe('work-cache')
    expect(read.source).toBe('work-cache')
    await search.execute({ query }, ctx)
    expect((await find.execute({ url: guide, query: 'fee' }, ctx)).isError).toBe(true)
    expect((await fetch.execute({ url: supplement }, ctx)).isError).toBe(true)
    await fetch.execute({ url: guide }, ctx)
    const next = await fetch.execute({ url: supplement }, ctx)
    expect(next.output).toContain('Fee is 6')
    expect((await fetch.execute({ url: root + '/extra' }, ctx)).isError).toBe(true)
    const found = await find.execute({ url: guide, query: 'item (3) costs $18.' }, ctx)
    expect(found.output).toContain('有效')
    expect(receipt.mock.calls.at(-1)?.[0]).toMatchObject({ url: guide, summary: expect.stringContaining('有效') })
    const tail = await read.execute({ url: guide, start: 12000 }, ctx)
    expect(parseWebPage(tail.output)).toMatchObject({ url: guide, from: 12000, text: expect.stringContaining('有效') })
    expect(tail.output).toContain(supplement)
    expect((await read.execute({ url: guide, start: 45000 }, ctx)).isError).toBe(true)
    expect((await find.execute({ url: guide, query: '.*' }, ctx)).output).toMatch(/no matching/i)
    expect(request).toHaveBeenCalledTimes(3)
    const [, otherFetch, , otherRead] = createWorkResearch(vi.fn())
    expect(otherFetch.inputSchema.safeParse({ url: guide }).success).toBe(false)
    expect(otherRead.inputSchema.safeParse({ url: guide }).success).toBe(false)
    expect(createWorkWeb([guide], receipt).inputSchema.safeParse({ url: supplement }).success).toBe(false)
  })

  it('does not grant arbitrary, unsafe, hidden, or action targets', async () => {
    const hidden = '<section hidden>' + hit(root + '/hidden') + '</section>'
    const unsafe = [
      'http://example.com/', 'https://10.0.0.1/', 'https://user:secret@example.com/', 'https://foo.lan/index',
      'https://example.com/?access_token=secret', 'https://example.com/checkout', 'https://example.com/%6cogin',
      '//duckduckgo.com/l/?uddg=https%3A%2F%2F127.0.0.1%2F', 'javascript:alert(1)',
    ]
    const other = '<a href="' + root + '/unlisted">Outside results</a>'
    const { request, search, fetch, receipt } = setup({
      [searchUrl]: hidden + other + unsafe.map(url => hit(url)).join('') + hit(guide),
      [guide]: [
        '<a href="//unrelated.example.org/">Outside site</a>',
        '<a download href="/file">Download</a><a aria-hidden="true" href="/hidden">More</a>',
        '<form action="/form"><input /></form><a href="/a?action=delete">Delete</a><a href="/login">Log in</a>',
        '<a href="https://user:password@docs.example.org/us">Restricted</a>',
      ].join(''),
    })
    expect(parseWebResults((await search.execute({ query }, ctx)).output)?.count).toBe(1)
    expect((await fetch.execute({ url: guide }, ctx)).output).not.toContain('<web-links')
    for (const url of [...unsafe, 'https://unrelated.example.org/', ...['/file', '/hidden', '/form', '/a?action=delete', '/login', '/unlisted'].map(x => root + x)]) {
      expect(fetch.inputSchema.safeParse({ url }).success).toBe(false)
    }
    expect(receipt).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('bounds repeated requests and never records a search result or HTTP error as evidence', async () => {
    const { request, search, fetch, receipt } = setup({ [searchUrl]: hit(guide) })
    for (let i = 0; i < 3; i++) expect((await search.execute({ query }, ctx)).isError).toBeFalsy()
    expect((await search.execute({ query }, ctx)).output).toMatch(/limit/i)
    for (let i = 0; i < 8; i++) expect((await fetch.execute({ url: guide }, ctx)).output).toMatch(/404/)
    expect((await fetch.execute({ url: guide }, ctx)).output).toMatch(/limit/i)
    expect(receipt).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(11)
  })

  it('blocks accidental sends, malformed options and attempts to send a credential as keywords', async () => {
    const { search, request } = setup()
    for (const input of [
      { query: 'API_TOKEN=private1234' }, { query: 'https://example.org' }, { query: 'user@example.org' }, { query: 'file /home/a' },
      { query: '!external guide' }, { query: 'foo\nbar' }, { query, limit: 100 }, { query, url: 'https://example.org' },
    ]) expect((await search.execute(input, ctx)).isError).toBe(true)
    const sandbox = { policy: { mode: 'read-only' as const, network: false, writableRoots: [] } }
    expect((await search.execute({ query }, { ...ctx, sandbox })).isError).toBe(true)
    expect((await search.execute({ query }, { ...ctx, signal: AbortSignal.abort() })).isError).toBe(true)
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects a provider challenge, does not follow challenge links, and adds no sources', async () => {
    const { search, fetch, request, receipt } = setup({ [searchUrl]: '<a href="' + guide + '">Check captcha</a>' })
    expect((await search.execute({ query }, ctx)).isError).toBe(true)
    expect(fetch.inputSchema.safeParse({ url: guide }).success).toBe(false)
    expect(receipt).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
  })
})

const assignment = 'Inspect public guide.'
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })

async function session(opts: {
  skipToggle?: boolean
  stopAfterSearch?: boolean
  stopBeforeReview?: boolean
  denied?: string
  rules?: SessionOptions['rules']
  allow?: SessionOptions['toolAllow']
} = {}) {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-research-')))
  const request = network()
  const model = new ScriptedMockModel({
    turns: [],
    byPrompt: [
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [{ kind: 'web', description: 'Look up prices', prompt: assignment }] })] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: 'Check the evidence now.', tasks: [] })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', {
        title: 'Budget', summary: 'Price and delivery fee.', name: 'Report', sections: [], format: 'none',
      })] },
    ],
    subagents: [
      { match: '[Work review]', steps: [{ text: 'Receipt available.' }] },
      { match: assignment, steps: [
        call('WebSearch', { query }),
        ...opts.stopAfterSearch ? [] : [
          call('WebFetch', { url: guide }), call('WebFetch', { url: supplement }),
          call('PageRead', { url: guide }), call('PageFind', { url: guide, query: 'Item (3)' }),
        ],
        { text: 'The worker says it checked all sources.' },
      ] },
    ],
  })
  const store = new MemorySessionStore()
  const s = createSession({ cwd: tmp, home: tmp, model, mode: 'auto', skillDirs: [], store, rules: opts.rules, toolAllow: opts.allow })
  const events: AgentEvent[] = []
  const stop = new AbortController()
  const before: number[] = []
  const preflight = s.teamError('work', undefined, undefined, opts.skipToggle ? undefined : true)
  if (!preflight) {
    for await (const e of s.send('Find public delivery information.', { team: 'work', workResearch: opts.skipToggle ? undefined : true, signal: stop.signal })) {
      events.push(e)
      if (opts.stopBeforeReview && e.type === 'step.start' && e.step === 2) stop.abort()
      if (e.type === 'permission.request') {
        before.push(request.mock.calls.length)
        s.respond(e.requestId, opts.denied === e.name ? 'deny' : 'approve_always')
      }
    }
  }
  const prompts = events.filter(e => e.type === 'permission.request')
  const done = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
  const row = done?.type === 'tool.result' ? JSON.parse(done.output) : undefined
  return { request, prompts, before, events, model, row, preflight, s, store }
}

describe('research sessions with scripted model and HTTPS transport', () => {
  it('approves each search and navigation even after approve-always, while local reading never asks for network access', async () => {
    const { row, before, prompts, model, events, preflight } = await session({ rules: { allow: ['WebSearch', 'WebFetch'] } })
    expect(preflight).toBeUndefined()
    expect(prompts.map(e => e.name), JSON.stringify(events).slice(-1200)).toEqual(['WebSearch', 'WebFetch', 'WebFetch'])
    expect(prompts.every(e => e.safety && !e.suggestedRule)).toBe(true)
    expect(before).toEqual([0, 1, 2])
    expect(row?.status, JSON.stringify(events).slice(-1000)).toBe('done')
    expect(row.sources.map((s: { ref: string }) => s.ref)).toEqual([guide, supplement])
    expect(events.filter(e => e.type === 'tool.result' && !e.isError && e.name.startsWith('Page'))).toHaveLength(2)
    const deliver = model.calls.find(c => c.tools?.some(t => t.name === 'DeliverWork'))
    expect(JSON.stringify(deliver?.prompt)).toContain('Item (3) costs $18.')
    expect(JSON.stringify(deliver?.prompt)).not.toContain('Find & compare')
  })

  it('does not permit a web assignment without the explicit toggle or an original link', async () => {
    const { request, events, prompts } = await session({ skipToggle: true })
    expect(request).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(0)
    expect(events.some(e => e.type === 'tool.call' && e.name === 'WebSearch')).toBe(false)
  })

  it('does not use search snippets as evidence even if the worker claims success', async () => {
    const { request, row } = await session({ stopAfterSearch: true })
    expect(request).toHaveBeenCalledTimes(1)
    expect(row).toMatchObject({ status: 'blocked', sources: [] })
  })

  it('neither persists page text in the checkpoint nor reuses search grants after an interruption', async () => {
    const { s, store, request, row } = await session({ stopBeforeReview: true })
    expect(row).toMatchObject({ status: 'blocked', checkpoint: { research: true } })
    const saved = store.loadWork(s.id)
    expect(saved).toBeTruthy()
    expect(saved).not.toContain('Item (3)')
    expect(request).toHaveBeenCalledTimes(3)
    const again: string[] = []
    for await (const e of s.send('Resume', { team: 'work', workRetry: row.workId })) {
      if (e.type === 'permission.request') {
        again.push(e.name)
        s.respond(e.requestId, 'approve')
      }
      if (e.type === 'done') expect(e.reason).toBe('stop')
    }
    expect(again).toEqual(['WebSearch', 'WebFetch', 'WebFetch'])
    expect(request).toHaveBeenCalledTimes(6)
    expect(store.loadWork(s.id)).toBeUndefined()
  })

  it.each(['WebSearch', 'WebFetch'])('stops on denial of %s', async denied => {
    const { request, row } = await session({ denied })
    expect(request).toHaveBeenCalledTimes(denied === 'WebSearch' ? 0 : 1)
    expect(row).toMatchObject({ status: 'blocked', sources: [] })
  })

  it('respects the search deny rule before sending keywords', async () => {
    const { request, prompts } = await session({ rules: { deny: ['WebSearch'] } })
    expect(request).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(0)
  })

  it.each(['WebSearch', 'WebFetch'])('rejects the option at preflight when %s is disabled', async banned => {
    const { request, preflight } = await session({ allow: name => name !== banned })
    expect(preflight).toBeTruthy()
    expect(request).not.toHaveBeenCalled()
  })
})
