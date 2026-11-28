// INV-6d3: the Connections page's 「你的价格」 card — rows ⇄ the table the server keeps (Connection.prices), the
// checks before saving, which connections show it, and the ring card's "your prices" note. English and Chinese.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSummary, TurnForecast } from '@ode/server'
import { pricedModels, pricesDirty, pricesToRows, rowsToPrices, takesPrices } from '../src/renderer/src/lib/conn-prices'
import { ConnectionPrices } from '../src/renderer/src/ui/ConnectionPrices'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const conn = (over: Partial<ConnectionSummary> = {}): ConnectionSummary =>
  ({
    id: 'c_relay',
    name: '公司中转',
    preset: 'custom',
    protocol: 'openai-chat',
    baseURL: '',
    key: 'stored',
    models: [
      { id: 'gpt-4o', enabled: true },
      { id: 'gpt-4o-mini', enabled: true },
      { id: 'qwen-max', enabled: false },
    ],
    enabled: true,
    usable: true,
    createdAt: '2026-11-12T00:00:00Z',
    updatedAt: '2026-11-12T00:00:00Z',
    ...over,
  }) as ConnectionSummary
const row = (model: string, pin: string, out: string, cachedIn = '') => ({ model, in: pin, cachedIn, out })

describe('INV-6d3 price rows', () => {
  it('table → rows: * first, then A–Z; and back unchanged', () => {
    const prices = { 'gpt-4o': { in: 18, out: 72, cachedIn: 9 }, '*': { in: 4, out: 16 }, 'a-model': { in: 1, out: 2 } }
    const rows = pricesToRows(prices)
    expect(rows.map((r) => r.model)).toEqual(['*', 'a-model', 'gpt-4o'])
    expect(rows[2]).toEqual(row('gpt-4o', '18', '72', '9'))
    expect(rowsToPrices(rows)).toEqual({ prices })
    expect(pricesToRows(undefined)).toEqual([])
  })
  it('blank rows are skipped, an empty model means *, no rows clears the table (null)', () => {
    expect(rowsToPrices([row('', '', ''), row(' ', '4', '16')])).toEqual({ prices: { '*': { in: 4, out: 16 } } })
    expect(rowsToPrices([])).toEqual({ prices: null })
    expect(rowsToPrices([row('', '', '')])).toEqual({ prices: null })
  })
  it('names the first bad row: missing / negative / too big / not a number, bad id, listed twice', () => {
    expect(rowsToPrices([row('*', '4', '')])).toMatchObject({ row: 0, error: expect.stringMatching(/input and output are needed/) })
    expect(rowsToPrices([row('*', '-1', '2')])).toMatchObject({ row: 0 })
    expect(rowsToPrices([row('*', '1', '20000')])).toMatchObject({ row: 0 })
    expect(rowsToPrices([row('*', '1', '2', 'abc')])).toMatchObject({ row: 0 })
    expect(rowsToPrices([row('*', '1', '2'), row('bad id!', '1', '2')])).toMatchObject({ row: 1, error: expect.stringMatching(/not a model id/) })
    expect(rowsToPrices([row('gpt-4o', '1', '2'), row('gpt-4o', '1', '2')])).toMatchObject({ row: 1, error: 'gpt-4o is listed twice' })
    setLangPref('zh-CN')
    expect(rowsToPrices([row('*', '1', '2'), row('', '1', '2')])).toMatchObject({ row: 1, error: '「其他所有模型」写了两次' })
  })
  it('dirty only when the table to save differs from the saved one', () => {
    const saved = { '*': { in: 4, out: 16 } }
    expect(pricesDirty(pricesToRows(saved), saved)).toBe(false)
    expect(pricesDirty([...pricesToRows(saved), row('', '', '')], saved)).toBe(false)
    expect(pricesDirty([row('*', '4', '17')], saved)).toBe(true)
    expect(pricesDirty([], saved)).toBe(true)
    expect(pricesDirty([], undefined)).toBe(false)
  })
  it('counts on models with a price (own row or *); only relays / custom endpoints take prices', () => {
    expect(pricedModels(conn())).toEqual({ priced: 0, on: 2 })
    expect(pricedModels(conn({ prices: { 'gpt-4o': { in: 1, out: 2 } } }))).toEqual({ priced: 1, on: 2 })
    expect(pricedModels(conn({ prices: { '*': { in: 1, out: 2 } } }))).toEqual({ priced: 2, on: 2 })
    expect(takesPrices(conn())).toBe(true)
    expect(takesPrices(conn({ builtin: 'deepseek', preset: 'deepseek' }))).toBe(false)
    expect(takesPrices(conn({ preset: 'custom' }))).toBe(false)
  })
})

describe('INV-6d3 「你的价格」 card', () => {
  const render = (c: ConnectionSummary) => renderToStaticMarkup(createElement(ConnectionPrices, { client: { updateConnection: vi.fn() } as any, conn: c, onChanged: async () => {} }))
  it('shows the saved rows, the priced count and the note (zh)', () => {
    setLangPref('zh-CN')
    const html = render(conn({ prices: { '*': { in: 4, out: 16 }, 'gpt-4o': { in: 18, cachedIn: 9, out: 72 } } }))
    expect(html).toContain('你的价格')
    expect(html).toContain('2 个模型里 2 个有价格')
    expect(html).toContain('value="18"')
    expect(html).toContain('value="9"')
    expect(html).toContain('添加价格')
    expect(html).toContain('只保存在这台电脑上')
    expect(html).not.toContain('conn-prices-save') // nothing changed yet
    expect(html.match(/class="conn-prices-row"/g)?.length).toBe(2)
  })
  it('empty table: no rows, only the add button (en); hidden for built-in vendors and the subscription', () => {
    const html = render(conn())
    expect(html).toContain('0 of 2 models priced')
    expect(html).not.toContain('class="conn-prices-row"')
    expect(html).toContain('Add a price')
    expect(render(conn({ builtin: 'deepseek', preset: 'deepseek' }))).toBe('')
    expect(render(conn({ preset: 'custom' }))).toBe('')
  })
})

describe('INV-6d3 ring card note', () => {
  const _f = (over: Partial<TurnForecast> = {}) =>
    ({ provider: 'conn:c_relay', model: 'gpt-4o', priced: true, basis: 'estimate', turns: 0, contextTokens: 1000, cacheWarm: false, peak: false, steps: { low: 1, typical: 2, high: 4 }, cny: { low: 0.01, typical: 0.02, high: 0.05 }, ...over }) as TurnForecast
})
