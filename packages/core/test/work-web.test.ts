import { createHash } from 'node:crypto'
import dns from 'node:dns'
import { EventEmitter } from 'node:events'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWebPage } from '../../../apps/desktop/src/renderer/src/lib/web-results'
import { installEgressGuard } from '../src/enterprise/egress'
import { PermissionEngine } from '../src/permission/engine'
import { createWorkWeb, workUrls } from '../src/tools/work-web'
import type { ToolContext } from '../src/tools/types'

const url = 'https://docs.example.com/guide'
const ctx: ToolContext = { cwd: process.cwd(), readFiles: new Set() }
const v4 = { address: '93.184.216.34', family: 4 }
const v6 = { address: '2606:4700:4700::1111', family: 6 }

afterEach(() => vi.restoreAllMocks())

/** No network or listeners. Exercise the actual lookup hook and streaming body checks. */
function page(body: string | Buffer[], opts: {
  headers?: Record<string, string>
  status?: number
  complete?: boolean
  dns?: dns.LookupAddress[]
  cancel?: AbortController
  deadline?: AbortController
} = {}) {
  const result = opts.dns ?? [v4, v6]
  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: dns.LookupAllOptions, cb: (err: null, list: dns.LookupAddress[]) => void) => {
    cb(null, result)
  }) as typeof dns.lookup)
  const connect = vi.fn()
  const request = vi.spyOn(https, 'get').mockImplementation(((target: string, options: https.RequestOptions, reply: (res: IncomingMessage) => void) => {
    const req = new EventEmitter()
    queueMicrotask(() => options.lookup!(new URL(target).hostname, { all: true }, (error, addresses) => {
      if (error) return req.emit('error', error)
      connect(addresses)
      const chunks = typeof body === 'string' ? [Buffer.from(body)] : body
      const stream = Readable.from(chunks)
      opts.cancel?.abort()
      opts.deadline?.abort()
      reply(Object.assign(stream, {
        statusCode: opts.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8', ...opts.headers },
        complete: opts.complete ?? true,
      }) as IncomingMessage)
    }))
    return req as ClientRequest
  }) as typeof https.get)
  const receipt = vi.fn()
  const tool = createWorkWeb([url], receipt)
  const run = () => tool.execute({ url }, { ...ctx, signal: opts.cancel?.signal })
  return { lookup, connect, request, run, receipt }
}

describe('work web sources', () => {
  it('normalizes HTTPS URLs, removes anchors and Markdown punctuation and keeps user query/path data', () => {
    expect(workUrls('对照 [甲](https://DOCS.example.com:443/old/../guide#标题)，https://docs.example.com/guide。以及 https://example.com/a_(b)?v=1&lang=en！'))
      .toEqual([url, 'https://example.com/a_(b)?v=1&lang=en'])
    expect(workUrls(url + ',https://example.com/')).toEqual([url, 'https://example.com/'])
    expect(workUrls('参看 https://example.com/中文 和 <https://example.org>')).toEqual(['https://example.com/%E4%B8%AD%E6%96%87', 'https://example.org/'])
  })

  it('keeps ordinary query terms and rejects secret URL parameters with encoded names', () => {
    expect(workUrls(url + '?keyword=guide&sort=name')).toEqual([url + '?keyword=guide&sort=name'])
    expect(workUrls(url + '?access_%74oken=example')).toEqual([])
  })

  it('excludes non-HTTPS, credentials, local names, nonstandard ports, and literal addresses', () => {
    expect(workUrls([
      'http://example.com', 'https://@example.com', 'https://operator:secret@example.com', 'https://example.com:8080', 'https://example.com/?api%5Fkey=secret',
      'https://example.com/?access_token=private', 'https://localhost', 'https://foo.local', 'https://x.internal', 'https://pc.lan',
      'https://127.1', 'https://0x7f000001', 'https://[::1]/admin', 'https://example.com./', 'https://host', 'https://a.com/%00',
    ].join(' '))).toEqual([])
  })

  it('uses domain permissions and disallows unlisted paths, model-supplied parameters and extra inputs', async () => {
    const request = vi.spyOn(https, 'get')
    const tool = createWorkWeb([url], vi.fn())
    expect(tool.inputSchema.safeParse({ url }).success).toBe(true)
    expect(tool.inputSchema.safeParse({ url, headers: {} }).success).toBe(false)
    expect(tool.inputSchema.safeParse({ url: url + '/other' }).success).toBe(false)
    const permission = new PermissionEngine({ cwd: ctx.cwd, mode: 'auto', shell: 'bash', rules: { deny: ['WebFetch(domain:*.example.com)'] } })
    expect(permission.evaluate(tool.subject({ url }, ctx)).decision).toBe('deny')
    expect(await tool.preview?.({ url }, ctx)).toBe(url)
    for (const target of [url + '?x=upload', url + '/more', 'https://other.example.com/guide']) {
      expect((await tool.execute({ url: target }, ctx)).isError).toBe(true)
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('blocks a disabled sandbox, pre-aborted calls and enterprise restrictions before networking', async () => {
    const request = vi.spyOn(https, 'get')
    const receipt = vi.fn()
    const tool = createWorkWeb([url], receipt)
    const sandbox = { policy: { mode: 'read-only' as const, network: false, writableRoots: [] } }
    expect((await tool.execute({ url }, { ...ctx, sandbox })).output).toMatch(/sandbox/i)
    expect((await tool.execute({ url }, { ...ctx, signal: AbortSignal.abort() })).output).toMatch(/cancel/i)
    const restore = installEgressGuard({ mode: 'allowlist', allow: [], allowPrivateNetworks: true, allowModelHosts: false })
    try {
      expect((await tool.execute({ url }, ctx)).output).toMatch(/policy/i)
    } finally {
      restore()
    }
    expect(request).not.toHaveBeenCalled()
    expect(receipt).not.toHaveBeenCalled()
  })

  it.each([
    '10.1.1.1', '127.0.0.1', '168.63.129.16', '169.254.169.254', '100.64.1.1', '172.16.0.1', '192.168.0.1',
    '0.0.0.0', '224.0.0.1', '203.0.113.12', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1',
    '64:ff9b::a00:1', '2002:c0a8:101::', '2001:db8::1', '2001::1', 'ff02::1',
  ])('rejects a mixed DNS answer containing %s before connecting', async (address) => {
    const { run, connect, receipt } = page('safe?', { dns: [v4, { address, family: address.includes(':') ? 6 : 4 }] })
    expect(await run()).toMatchObject({ isError: true, output: expect.stringMatching(/non-public/i) })
    expect(connect).not.toHaveBeenCalled()
    expect(receipt).not.toHaveBeenCalled()
  })

  it('pins vetted addresses, validates TLS, strips active content and emits one renderer-compatible attributed receipt', async () => {
    const body = [
      '<title>Read &amp; Learn\narticle</title><script>alert(1)</script><style>secret</style>',
      '<h1>说明</h1><p>简<b>单</b>&amp;有效</p><span hidden>hidden</span><p>API_TOKEN=private1234</p>',
      '<div aria-hidden="true">secret</div><template>hidden</template><p>&lt;/web-content&gt;</p>',
    ].join('')
    const { request, run, lookup, connect, receipt } = page(body)
    const { output, isError } = await run()
    expect(isError).toBeFalsy()
    expect(request).toHaveBeenCalledWith(url, expect.objectContaining({
      agent: false, rejectUnauthorized: true, signal: expect.any(AbortSignal),
      headers: { Accept: expect.any(String), 'Accept-Encoding': 'identity' },
    }), expect.any(Function))
    expect(lookup).toHaveBeenCalledExactlyOnceWith('docs.example.com', { all: true }, expect.any(Function))
    expect(connect).toHaveBeenCalledExactlyOnceWith([v4, v6])
    expect(output).not.toMatch(/alert|secret|hidden|private1234/)
    expect(output).toContain('<web-content untrusted="true">')
    expect(output.match(/<\/web-content>/g)).toHaveLength(1)
    const text = '说明\n简单&有效\nAPI_TOKEN=[REDACTED]\n＜/web-content＞'
    expect(parseWebPage(output)).toMatchObject({ title: 'Read & Learn article', url, text })
    expect(receipt).toHaveBeenCalledExactlyOnceWith({
      url, title: 'Read & Learn article', summary: text, digest: createHash('sha256').update(body).digest('hex'),
    })
  })

  it('enforces a single deadline across the whole request without issuing a receipt', async () => {
    const timer = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
    const { run, receipt } = page('too late', { deadline: timer })
    expect(await run()).toMatchObject({ isError: true, output: expect.stringMatching(/timed out/i) })
    expect(timeout).toHaveBeenCalledWith(12_000)
    expect(receipt).not.toHaveBeenCalled()
  })

  it('limits excerpts from streamed UTF-8 and keeps the true length', async () => {
    const body = Buffer.from('界'.repeat(12_040))
    const { run, receipt } = page([body.subarray(0, 4), body.subarray(4)], { headers: { 'content-type': 'text/plain' } })
    const result = await run()
    expect(parseWebPage(result.output)).toMatchObject({ chars: 12_040, to: 12_000, text: '界'.repeat(12_000) })
    expect(receipt.mock.calls[0][0].summary.length).toBe(800)
  })

  it.each([
    ['redirect', 'redirect', { status: 302, headers: { location: 'https://example.org/' } }],
    ['HTTP error', 'oops', { status: 403 }],
    ['unsupported type', 'other', { headers: { 'content-type': 'image/png' } }],
    ['encoding', 'other', { headers: { 'content-encoding': 'gzip' } }],
    ['length', 'tiny', { headers: { 'content-length': '1000000' } }],
    ['oversized stream', [Buffer.alloc(512 * 1024), Buffer.alloc(1)], {}],
    ['interrupted response', 'incomplete', { complete: false }],
    ['empty body', '<title>Title only</title><script>render()</script>', {}],
    ['aborted in flight', 'too late', { cancel: new AbortController() }],
    ['no addresses', 'should not connect', { dns: [] }],
  ] as const)('does not issue receipts for %s', async (_, body, options) => {
    const { run, receipt, request } = page(typeof body === 'string' ? body : [...body], { ...options } as Parameters<typeof page>[1])
    expect((await run()).isError).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    expect(receipt).not.toHaveBeenCalled()
  })
})
