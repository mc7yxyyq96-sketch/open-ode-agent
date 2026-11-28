// BL-303: every HTTP route survives garbage input: no 5xx, no crash, the server still answers afterwards
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '@ode/server'

// routes that reach outside the test box (network, other processes, OS settings) or never end
const SKIP = /^\/api\/(remote|subscription|marketplaces|connectors|mcp|evals|openbot|browser|channels|feedback|local-models|lsp|plugins\/install)|\/events$|^\/api\/activity$|\/(test|refresh|check|install|setup|service|open)$/

const JUNK_BODIES: Array<[string, string | undefined]> = [
  ['empty', undefined],
  ['not json', '{oops'],
  ['null', 'null'],
  ['array', '[1,2,3]'],
  ['number', '42'],
  ['empty object', '{}'],
  [
    'wrong types',
    JSON.stringify({ cwd: 123, text: ['a'], id: {}, path: null, name: 5, message: false, model: [], provider: 7, mode: {}, index: 'x', paths: 'a', ids: 'a', scope: 1, value: {}, enabled: 'yes', prompt: 9, title: [], base: 3, files: 1 }),
  ],
  ['relative path', JSON.stringify({ cwd: 'relative/dir', path: '../../etc/passwd', file: '..', name: '../x', id: '../../x' })],
  ['huge string', JSON.stringify({ text: 'x'.repeat(300_000), message: 'y'.repeat(300_000), title: 'z'.repeat(300_000) })],
]
const PARAMS = ['x', '..', '%00', 'a'.repeat(300), '0', '-1']
const QUERIES = ['', '?cwd=1', '?cwd=/nonexistent/zzz&path=..&since=-5&limit=abc&index=NaN&q=%5B&state=zz&scope=zz']

let home: string
let app: ReturnType<typeof createApp>['app']
let close: () => Promise<void> | void
let routes: Array<{ method: string; path: string }> = []

const call = (method: string, url: string, body?: string) =>
  app.request(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body !== undefined && method !== 'GET' ? { body } : {}) })

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'route-fuzz-'))
  const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50 } as any)
  app = a.app
  close = a.close
  const seen = new Set<string>()
  routes = a.app.routes.filter((r) => r.method !== 'ALL' && !SKIP.test(r.path) && !seen.has(`${r.method} ${r.path}`) && !!seen.add(`${r.method} ${r.path}`))
})
afterAll(async () => {
  await close?.()
})

describe('BL-303: route fuzz', () => {
  it('covers a meaningful number of routes', () => {
    expect(routes.length).toBeGreaterThan(120)
  })

  it('no route answers 5xx to junk bodies, bad path params or bad queries; the server keeps working', async () => {
    const bad: string[] = []
    let calls = 0
    for (const r of routes) {
      const params = r.path.match(/:[A-Za-z]+/g) ?? []
      for (const p of params.length ? PARAMS : ['x']) {
        const filled = r.path.replace(/:[A-Za-z]+\??/g, p)
        for (const q of r.method === 'GET' || r.method === 'DELETE' ? QUERIES : ['']) {
          for (const [label, body] of r.method === 'GET' || r.method === 'DELETE' ? [['none', undefined] as [string, undefined]] : JUNK_BODIES) {
            if (p !== 'x' && label !== 'empty object' && label !== 'none' && params.length) continue // keep the matrix small
            calls++
            let status = 0
            let text = ''
            try {
              const res = await call(r.method, filled + q, body)
              status = res.status
              if (status >= 500) text = (await res.text()).slice(0, 160)
              else await res.arrayBuffer()
            } catch (e) {
              status = 599
              text = String((e as Error)?.message ?? e).slice(0, 160)
            }
            if (status >= 500) bad.push(`${r.method} ${filled}${q} [${label}] → ${status} ${text}`)
          }
        }
      }
    }
    expect(calls).toBeGreaterThan(1500)
    expect(bad.slice(0, 40)).toEqual([])
    const h = await call('GET', '/api/health')
    expect(h.status).toBe(200)
  }, 180_000)
})
