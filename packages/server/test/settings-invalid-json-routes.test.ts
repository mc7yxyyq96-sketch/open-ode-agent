// A settings.json with a JSON mistake: desktop/phone requests get one plain 409 instead of a 500 with parser text
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { settingsProblem } from '../src/settings-problem'

const BROKEN = '{\n  "model": "x",\n}\n'
const closers: Array<() => unknown> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

function boot(uiLocale?: string) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sinv-')))
  fs.mkdirSync(path.join(home, '.ode'))
  const file = path.join(home, '.ode', 'settings.json')
  fs.writeFileSync(file, BROKEN)
  const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript: [{ text: 'hi' }] }, ...(uiLocale ? { uiLocale } : {}) } as any)
  closers.push(() => a.close?.())
  const call = (method: string, url: string, body?: unknown) =>
    a.app.request(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { home, file, call }
}

describe('settings.json with a JSON mistake', () => {
  it('starting a new chat says which file is broken, where, and the usual cause (409, not 500)', async () => {
    const { home, file, call } = boot()
    const res = await call('POST', '/api/sessions', { cwd: home })
    expect(res.status).toBe(409)
    const j = (await res.json()) as { error: string; code: string; hint: string; file: string }
    expect(j.code).toBe('settings_invalid')
    expect(j.file).toBe(file)
    expect(j.error).toBe(`Open Ode Agent can't read ${file}: it is not valid JSON (line 3 column 1). ${j.hint}`)
    expect(j.hint).toMatch(/comma after the last item or a missing quote/)
    expect(j.error).not.toMatch(/Expected double-quoted|position \d+/)
    expect(fs.readFileSync(file, 'utf8')).toBe(BROKEN)
  })

  it('settings pages (memory, spend limit, sandbox, skills) answer the same way', async () => {
    const { home, call } = boot()
    for (const u of ['/api/memory', '/api/spend-limit', '/api/sandbox', '/api/skills', '/api/step-limit']) {
      const res = await call('GET', `${u}?cwd=${encodeURIComponent(home)}`)
      expect(res.status, u).toBe(409)
      expect(((await res.json()) as { code: string }).code, u).toBe('settings_invalid')
    }
  })

  it('in Chinese when the app runs in Chinese', async () => {
    const { home, file, call } = boot('zh-CN')
    const j = (await (await call('POST', '/api/sessions', { cwd: home })).json()) as { error: string; hint: string }
    expect(j.error).toBe(`Open Ode Agent 读不了 ${file}：它不是有效的 JSON（第 3 行第 1 列）。${j.hint}`)
    expect(j.hint).toMatch(/多了逗号/)
  })

  it('once the file is fixed the next request works without restarting', async () => {
    const { home, file, call } = boot()
    expect((await call('POST', '/api/sessions', { cwd: home })).status).toBe(409)
    fs.writeFileSync(file, '{\n  "memory": { "enabled": true }\n}\n')
    const ok = await call('POST', '/api/sessions', { cwd: home })
    expect(ok.status, await ok.clone().text()).toBe(201)
  })

  it('a broken project .ode/settings.json is named too', async () => {
    const { home, call } = boot()
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), '{}')
    const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sinv-proj-')))
    fs.mkdirSync(path.join(proj, '.ode'))
    const pf = path.join(proj, '.ode', 'settings.json')
    fs.writeFileSync(pf, '{"permissions": {"allow": ["Read"]')
    const res = await call('POST', '/api/sessions', { cwd: proj })
    expect(res.status).toBe(409)
    const j = (await res.json()) as { error: string; file: string }
    expect(j.file).toBe(pf)
    expect(j.error).toContain(pf)
  })

  it('other errors are left alone', () => {
    expect(settingsProblem(new Error('disk on fire'))).toBeUndefined()
    expect(settingsProblem('Invalid JSON in x: y')).toBeUndefined()
    expect(settingsProblem(new Error('Invalid JSON in /a/settings.json: Unexpected end of JSON input'))?.where).toBe('Unexpected end of JSON input')
  })
})
