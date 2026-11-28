// INV-6d2: a relay / OpenAI-compatible connection priced from the user's own price table (¥ per 1M tokens).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addConnection, cleanConnPrices, connCostUSD, connPriceFor, listConnections, parsePriceArgs, updateConnection, usageCostUSD, USD_TO_CNY } from '../src'

const conns = [
  { id: 'c_relay', prices: { '*': { in: 2, cachedIn: 0.2, out: 8 }, 'big-model': { in: 10, out: 40 } } },
  { id: 'c_none' },
]
const u = { inputTokens: 1_000_000, cacheReadTokens: 500_000, outputTokens: 100_000 }

describe('INV-6d2 connection price table', () => {
  it('a model entry wins over *, * covers the rest, other providers have none', () => {
    expect(connPriceFor('conn:c_relay', 'big-model', conns)).toEqual({ in: 10, out: 40 })
    expect(connPriceFor('conn:c_relay', 'small', conns)).toEqual({ in: 2, cachedIn: 0.2, out: 8 })
    expect(connPriceFor('conn:c_none', 'x', conns)).toBeUndefined()
    expect(connPriceFor('deepseek', 'deepseek-v4-pro', conns)).toBeUndefined()
    expect(connPriceFor('conn:c_gone', 'x', conns)).toBeUndefined()
  })
  it('cost of a call: cached part at the cached price; without a cached price the cache is not discounted', () => {
    const cny = (usd: number) => usd * USD_TO_CNY
    expect(cny(connCostUSD({ in: 2, cachedIn: 0.2, out: 8 }, u))).toBeCloseTo(0.5 * 2 + 0.5 * 0.2 + 0.1 * 8, 9)
    expect(cny(connCostUSD({ in: 10, out: 40 }, u))).toBeCloseTo(10 + 4, 9)
    expect(cny(usageCostUSD('conn:c_relay', 'small', u, conns)!)).toBeCloseTo(1.9, 9)
    expect(usageCostUSD('conn:c_none', 'x', u, conns)).toBeUndefined()
    expect(usageCostUSD('deepseek', 'deepseek-v4-pro', u, conns)).toBeGreaterThan(0) // DeepSeek keeps its list price
    expect(usageCostUSD('deepseek', 'deepseek-v4-pro', u, [{ id: 'x', prices: { '*': { in: 0, out: 0 } } }])).toBeGreaterThan(0)
  })
  it('validates prices', () => {
    expect(cleanConnPrices({ m: { in: '1.5', out: 6 } })).toEqual({ m: { in: 1.5, out: 6 } })
    expect(() => cleanConnPrices({ m: { in: -1, out: 1 } })).toThrow(/0 to/)
    expect(() => cleanConnPrices({ m: { in: 1, out: 1e9 } })).toThrow(/0 to/)
    expect(() => cleanConnPrices({ m: { in: 1 } })).toThrow(/out/)
    expect(() => cleanConnPrices({ 'bad id!': { in: 1, out: 1 } })).toThrow(/invalid model/)
    expect(() => cleanConnPrices({ 'gemini-2.5-flash-thinking-*': { in: 1, out: 1 } })).toThrow(/invalid model/)
    expect(cleanConnPrices({ '*': { in: 1, out: 2 } })).toEqual({ '*': { in: 1, out: 2 } })
    expect(() => cleanConnPrices([])).toThrow()
  })
  it('/cost price arguments', () => {
    expect(parsePriceArgs('4 16 1')).toEqual({ key: 'model', price: { in: 4, out: 16, cachedIn: 1 } })
    expect(parsePriceArgs('4 16 all')).toEqual({ key: '*', price: { in: 4, out: 16 } })
    expect(parsePriceArgs('off')).toEqual({ clear: 'model' })
    expect(parsePriceArgs('off all')).toEqual({ clear: '*' })
    expect(parsePriceArgs('4')).toEqual({ error: 'usage' })
    expect(parsePriceArgs('x 2')).toMatchObject({ error: expect.stringContaining('in must be a number') })
  })
  it('saved on the connection, cleared with null; a bad table is refused', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-price-'))
    const c = addConnection(home, { preset: 'custom', name: 'Relay', baseURL: 'https://relay.invalid/v1', prices: { '*': { in: 1, out: 2 } } })
    expect(listConnections(home)[0]!.prices).toEqual({ '*': { in: 1, out: 2 } })
    expect(() => updateConnection(home, c.id, { prices: { '*': { in: 1, out: -2 } } })).toThrow(/out must be/)
    updateConnection(home, c.id, { prices: null })
    expect(listConnections(home)[0]!.prices).toBeUndefined()
    updateConnection(home, c.id, { name: 'Relay 2' })
    expect(listConnections(home)[0]!.prices).toBeUndefined()
  })
})
