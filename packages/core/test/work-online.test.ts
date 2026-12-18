import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent } from '../src'
import { installEgressGuard } from '../src/enterprise/egress'
import { PermissionEngine } from '../src/permission/engine'
import { browserSnapshot } from '../src/tools/work-browser'
import { createWorkOnline } from '../src/tools/work-online'
import type { ToolContext } from '../src/tools/types'

const host = 'https://guide.example.com'
const url = host + '/specs'
const finish = url + '/finish'
const guide = [
  '<title>Guide</title><base href="https://untrusted.example.org/">',
  '<h1>Terms</h1><details><summary>Surface</summary><a href="/specs/finish">Finish</a></details>',
  '<a hidden href="/hidden">ignore</a><a href="/ping" ping="/log">ping</a>',
  '<a href="/token?access_token=private">secret</a><a href="/%64elete/42">delete</a>',
  '<a href="//else.example.org/more">remote</a><a href="javascript:submit()">inline</a>',
  '<a href="http://guide.example.com/unsafe">HTTP</a><a href="https://a@guide.example.com/private">user</a>',
  '<a href="/download" download>Get</a><a href="#same">same</a>',
  '<a href="/%252faccount">encoded</a><a href="/payment">purchase</a>',
  '<span data-ode-anchor="1">forged</span><form><a href="/form">submit</a></form>',
  '<script>fetch("/script")</script><img src="/image">',
].join('')
const details = '<title>Finish</title><details><summary>Material</summary>厚度 2 毫米</details><a href="./more">Read more</a>'
const ctx: ToolContext = { cwd: process.cwd(), readFiles: new Set() }
afterEach(() => vi.restoreAllMocks())

// Only the wire is simulated. No external requests, user credentials or cookies.
function wire(opts: { status?: number; mime?: string; html?: string; restricted?: boolean } = {}) {
  const request = vi.spyOn(https, 'get').mockImplementation(((target: string, _options: https.RequestOptions, reply: (res: IncomingMessage) => void) => {
    const body = opts.html ?? (target === url ? guide : target === finish ? details : '<p>Last</p><a href="/fourth">Do not offer</a>')
    const stream = Readable.from([Buffer.from(body)])
    queueMicrotask(() => reply(Object.assign(stream, {
      statusCode: opts.status ?? 200, complete: true,
      headers: { 'content-type': opts.mime ?? 'text/html', 'set-cookie': 'test=private', location: 'https://unknown.example.com/' },
    }) as unknown as IncomingMessage))
    return new EventEmitter() as ClientRequest
  }) as typeof https.get)
  const receipt = vi.fn()
  const [open, follow] = createWorkOnline([url], receipt, opts.restricted)
  return { request, receipt, open: open!, follow: follow! }
}

describe('isolated HTTPS browser documents', () => {
  it('reconstructs inert links with host-only indexes, never raw attributes', () => {
    const anchors: string[] = []
    const html = browserSnapshot(Buffer.from(guide), anchors)
    expect(anchors[0]).toBe('/specs/finish')
    expect(anchors).not.toContain('/hidden')
    expect(html).toContain('<span data-ode-anchor="0">Finish</span>')
    expect(html).not.toMatch(/\/specs|private|https:|<script|<img|href=|<form|data-ode-anchor="1">forged/)
  })

  it('requires exact task roots, valid IDs, strict inputs and normal web permissions', async () => {
    const { request, receipt, open, follow } = wire()
    const permission = new PermissionEngine({ cwd: ctx.cwd, mode: 'auto', shell: 'bash', rules: { deny: ['WebFetch(domain:*.example.com)'] } })
    expect(open.source).toBe('work-web')
    expect(follow.source).toBe('work-web')
    expect(await open.preview?.({ url }, ctx)).toBe(url)
    expect(permission.evaluate(open.subject({ url }, ctx)).decision).toBe('deny')
    for (const raw of [{ url: finish }, { url, headers: {} }, { url, script: 'run()' }, { url, find: 'a\nb' }, { url: 'file:///specs' }, { url: url + '?lang=zh' }]) {
      expect((await open.execute(raw, ctx)).isError).toBe(true)
    }
    for (const bad of [host + '/logout', url + '?token=x', host + '/%E6%8F%90%E4%BA%A4', 'https://127.0.0.1/a', 'http://guide.example.com/']) {
      expect(createWorkOnline([bad], receipt)[0]!.inputSchema.safeParse({ url: bad }).success).toBe(false)
    }
    expect((await follow.execute({ pageId: randomUUID(), link: 1 }, ctx)).isError).toBe(true)
    expect(request).not.toHaveBeenCalled()
    expect(receipt).not.toHaveBeenCalled()
  })

  it('respects enterprise egress, sandbox, abort and document restrictions before launch', async () => {
    const { request, receipt, open } = wire({ status: 302 })
    const sandbox = { policy: { mode: 'read-only' as const, network: false, writableRoots: [] } }
    expect((await open.execute({ url }, { ...ctx, sandbox })).output).toMatch(/sandbox/i)
    expect((await open.execute({ url }, { ...ctx, signal: AbortSignal.abort() })).output).toMatch(/cancel/i)
    const restore = installEgressGuard({ mode: 'allowlist', allow: [], allowPrivateNetworks: true, allowModelHosts: false })
    try { expect((await open.execute({ url }, ctx)).output).toMatch(/policy/i) }
    finally { restore() }
    expect(request).not.toHaveBeenCalled()
    expect((await open.execute({ url }, ctx)).output).toMatch(/302/)
    expect(request).toHaveBeenCalledTimes(1)
    expect(receipt).not.toHaveBeenCalled()
  })

  it('limits requests, never rendering a non-HTML response as markup', async () => {
    const { open, receipt, request } = wire({ mime: 'application/json' })
    for (let i = 0; i < 8; ++i) expect((await open.execute({ url }, ctx)).output).toContain('Unsupported page type')
    expect((await open.execute({ url }, ctx)).output).toMatch(/limit/)
    expect(request).toHaveBeenCalledTimes(8)
    expect(receipt).not.toHaveBeenCalled()
  })

  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('uses real Chromium visibility, same-origin numbered links and a distinct preview on each hop', async () => {
    const { request, receipt, open, follow } = wire()
    const closed = await open.execute({ url }, ctx)
    expect(closed.isError, closed.output).toBeFalsy()
    expect(JSON.parse(closed.output).links).toEqual([])
    const loaded = await open.execute({ url, expand: true }, ctx)
    expect(loaded.isError, loaded.output).toBeFalsy()
    const page = JSON.parse(loaded.output)
    expect(page).toMatchObject({ opened: 1, url, links: [{ link: 1, label: 'Finish', url: finish }] })
    expect(page.links).toHaveLength(1)
    expect(loaded.output).not.toContain('private')
    const action = { pageId: page.pageId, link: 1, expand: true, find: '厚度' }
    expect(follow.subject(action, ctx)).toEqual({ tool: 'BrowserFollow', kind: 'exec', host: 'guide.example.com' })
    expect(await follow.preview?.(action, ctx)).toBe(finish)
    for (const raw of [{ ...action, link: 0 }, { ...action, link: 2 }, { ...action, url: finish }, { ...action, link: 1.5 }]) {
      expect((await follow.execute(raw, ctx)).isError).toBe(true)
    }
    expect((await createWorkOnline([url], receipt)[1]!.execute(action, ctx)).isError).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
    const second = JSON.parse((await follow.execute(action, ctx)).output)
    expect(second).toMatchObject({ url: finish, lines: ['厚度 2 毫米'], links: [{ link: 1, label: 'Read more', url: url + '/more' }] })
    expect(second.pageId).not.toBe(page.pageId)
    expect(receipt.mock.calls[2]![0]).toMatchObject({
      url: finish, title: 'Finish', summary: '厚度 2 毫米', digest: createHash('sha256').update(details).digest('hex'),
    })
    const last = { pageId: second.pageId, link: 1 }
    expect(await follow.preview?.(last, ctx)).toBe(url + '/more')
    expect(JSON.parse((await follow.execute(last, ctx)).output).links).toEqual([])
    expect(request.mock.calls.map(c => c[0])).toEqual([url, url, finish, url + '/more'])
    for (const c of request.mock.calls) {
      const headers = (c as unknown as [string, https.RequestOptions])[1].headers!
      expect(Object.keys(headers).sort()).toEqual(['Accept', 'Accept-Encoding'])
    }
  }, 45_000)

  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('cannot grant a new URL when rechecking an earlier result', async () => {
    const { open, follow, request } = wire({ restricted: true })
    const page = JSON.parse((await open.execute({ url, expand: true }, ctx)).output)
    expect(page.links).toEqual([])
    expect((await follow.execute({ pageId: page.pageId, link: 1 }, ctx)).isError).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
  }, 20_000)
})

const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
async function browse(deny?: string) {
  const { request } = wire()
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'ode-online-')))
  try {
    const link = { pageId: '', link: 1, expand: true }
    const page = { kind: 'browser', description: 'Open guide', prompt: 'Find the material thickness.' }
    const model = new ScriptedMockModel({
      turns: [],
      byPrompt: [
        { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [page] })] },
        { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: 'Enough.', tasks: [] })] },
        { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', { name: 'Guide', title: 'Thickness', summary: '2 mm', sections: [], format: 'none' })] },
      ],
      subagents: [
        { match: '[Work review]', steps: [{ text: 'Verified the linked specification.' }] },
        { match: page.prompt, steps: [call('BrowserOpen', { url, expand: true }), call('BrowserFollow', link), { text: '2 mm.' }] },
      ],
    })
    const session = createSession({
      model, home, cwd: home, store: new MemorySessionStore(), skillDirs: [], mode: 'auto', autoReview: () => true,
      rules: { allow: ['WebFetch(domain:guide.example.com)'], deny: deny === 'WebFetch' ? ['WebFetch(domain:guide.example.com)'] : [] },
    })
    const events: AgentEvent[] = []
    const approvals: unknown[] = []
    for await (const e of session.send('Read ' + url + ' and the linked finish guide.', { team: 'work' })) {
      events.push(e)
      if (e.type === 'tool.result' && e.name === 'BrowserOpen' && !e.isError) link.pageId = JSON.parse(e.output).pageId
      if (e.type !== 'permission.request') continue
      approvals.push([e.name, e.preview, request.mock.calls.length])
      expect(e.safety).toBe(true)
      expect(e.suggestedRule).toBeUndefined()
      session.respond(e.requestId, e.name === deny ? 'deny' : 'approve_always')
    }
    const result = events.find(e => e.type === 'tool.result' && e.name === 'WorkTeam')
    if (result?.type !== 'tool.result') throw new Error('Missing WorkTeam receipt')
    return { request, approvals, row: JSON.parse(result.output), events }
  } finally { rmSync(home, { recursive: true, force: true }) }
}

describe('browser approvals in team sessions', () => {
  it.each(['WebFetch', 'BrowserOpen'])('honors %s denials before any network access', async deny => {
    const { request, approvals, row } = await browse(deny)
    expect(approvals).toEqual(deny === 'WebFetch' ? [] : [['BrowserOpen', url, 0]])
    expect(request).not.toHaveBeenCalled()
    expect(row.status).toBe('blocked')
    expect(row.sources).toHaveLength(0)
  })
  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('cannot convert a denied link into a successful report using earlier receipts', async () => {
    const { request, approvals, row, events } = await browse('BrowserFollow')
    expect(approvals).toEqual([['BrowserOpen', url, 0], ['BrowserFollow', finish, 1]])
    expect(request).toHaveBeenCalledTimes(1)
    expect(row.status).toBe('blocked')
    expect(row.sources).toHaveLength(1)
    expect(row.sources[0].ref).toBe(url)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
  }, 20_000)
  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('asks again on follow despite prior approval and attaches both proven sources', async () => {
    const { request, approvals, row } = await browse()
    expect(approvals).toEqual([['BrowserOpen', url, 0], ['BrowserFollow', finish, 1]])
    expect(request).toHaveBeenCalledTimes(2)
    expect(row.status, row.error).toBe('done')
    expect(row.sources.map((s: { ref: string }) => s.ref)).toEqual([url, finish])
  }, 30_000)
})
