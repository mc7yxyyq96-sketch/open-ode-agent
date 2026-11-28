import { beforeEach, describe, expect, it } from 'vitest'
import { FINDING_TEXT, relayReportView, testNote } from '../src/renderer/src/lib/connections'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { checkRelay } from '../../../packages/core/src/index'

const J = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
const HTML = () => new Response('<html>x</html>', { status: 200, headers: { 'content-type': 'text/html' } })
const cur = { baseURL: 'https://r.io', protocol: 'openai-chat' as const }

// a relay whose API lives at /v1 and speaks Anthropic Messages (Sub2API style)
const sub2 = (async (input: any, init: any = {}) => {
  const u = new URL(String(input))
  const h = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
  if (u.pathname === '/v1/models') return h['x-api-key'] === 'k' ? J({ data: [{ id: 'claude-x' }] }) : J({}, 401)
  if (u.pathname === '/v1/messages') return J({}, 400)
  return HTML()
}) as typeof fetch

describe('BL-273 health report view', () => {
  beforeEach(() => _resetLocale({ pref: 'en', langs: ['en'] }))

  it('every finding sentence has a zh-CN translation with the same placeholders', () => {
    for (const [code, en] of Object.entries(FINDING_TEXT)) {
      const zh = ZH_CN[en]
      expect(zh, code).toBeTruthy()
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      expect(vars(zh!), code).toEqual(vars(en))
    }
  })

  it('a broken setup gets a fix with a readable summary and translated lines', async () => {
    const r = await checkRelay({ baseURL: cur.baseURL, protocol: cur.protocol, key: 'k' }, { fetch: sub2 })
    const v = relayReportView(r, cur)
    expect(v.tone).toBe('warn')
    expect(v.title).toBe('Found a problem we can fix')
    expect(v.fix).toMatchObject({ baseURL: 'https://r.io/v1', protocol: 'anthropic' })
    expect(v.fix!.summary).toBe('Change the base URL to https://r.io/v1 and the protocol to Anthropic Messages')
    expect(v.lines.map((l) => l.text).join('\n')).toContain('This relay speaks Anthropic Messages, not OpenAI Chat Completions.')
    _resetLocale({ pref: 'zh-CN', langs: ['zh-CN'] })
    const z = relayReportView(r, cur)
    expect(z.title).toBe('发现问题，可以一键修复')
    expect(z.fix!.summary).toBe('把接口地址改为 https://r.io/v1，协议改为 Anthropic Messages')
    expect(z.lines.map((l) => l.text)).toContain('这个中转站使用的是 Anthropic Messages，不是 OpenAI Chat Completions。')
  })

  it('healthy relay → ok tone, no fix; unreachable → bad', async () => {
    const good = await checkRelay({ baseURL: 'https://r.io/v1', protocol: 'anthropic', key: 'k' }, { fetch: sub2 })
    expect(relayReportView(good, { baseURL: 'https://r.io/v1', protocol: 'anthropic' })).toMatchObject({ tone: 'ok', title: 'This relay looks healthy', fix: undefined })
    const down = await checkRelay({ baseURL: 'https://r.io/v1', protocol: 'anthropic' }, { fetch: (async () => { throw new Error('fetch failed') }) as any })
    const v = relayReportView(down, cur)
    expect(v.tone).toBe('bad')
    expect(v.lines[0]!.text).toMatch(/^Could not reach r\.io/)
  })

  it('prices read like a price list', async () => {
    const pricey = (async (input: any, init: any) => {
      const u = new URL(String(input))
      if (u.pathname === '/api/status') return J({ success: true, data: { system_name: 'X' } })
      if (u.pathname === '/api/pricing') return J({ success: true, data: [{ model_name: 'm', quota_type: 0, model_ratio: 1.25, completion_ratio: 4 }], group_ratio: { default: 1 } })
      return sub2(input, init)
    }) as typeof fetch
    const r = await checkRelay({ baseURL: 'https://r.io/v1', protocol: 'anthropic', key: 'k' }, { fetch: pricey })
    const v = relayReportView(r, { baseURL: 'https://r.io/v1', protocol: 'anthropic' })
    expect(v.relay).toBe('New API · X')
    expect(v.prices).toEqual([{ id: 'm', text: '$2.50 in / $10.00 out per 1M tokens' }])
    expect(v.priceNote).toBeTruthy()
  })
})

describe('BL-273c plain Test button', () => {
  it('speaks the same plain words in zh-CN', () => {
    _resetLocale({ pref: 'zh-CN', langs: ['zh-CN'] })
    expect(testNote({ ok: false, kind: 'html', models: [], latencyMs: 5 }).text).toBe('这个地址返回的是网页，不是接口。接口通常在同一个地址后面加 /v1。')
    expect(testNote({ ok: true, kind: 'empty', models: [], latencyMs: 12 }).text).toContain('没有列出任何模型')
    _resetLocale({ pref: 'en', langs: ['en'] })
  })
})
