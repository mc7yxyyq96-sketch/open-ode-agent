import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-112: the agent replies in the interface language (no network: DeepSeek over a fake fetch that records the prompt)
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-lang-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-lang-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'
const chunk = (o: object) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', ...o })
function fakeDeepSeek() {
  const systems: string[] = []
  const f = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    const sys = (body.messages ?? []).find((m: { role: string }) => m.role === 'system')
    systems.push(typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content ?? ''))
    return new Response(
      sse([
        chunk({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] }),
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10 } }),
      ]),
      { status: 200 },
    )
  }) as typeof fetch
  return { fetch: f, systems }
}
async function boot(fetch: typeof globalThis.fetch, uiLocale?: string) {
  const s = await startServer({ home, env: { DEEPSEEK_API_KEY: 'sk-not-real', ODE_SPEND_LEDGER: path.join(home, 'ledger.jsonl') }, modelOptions: { fetch } as any, heartbeatMs: 50, uiLocale })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
async function turn(c: AgentClient, id: string, text: string) {
  const done = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e: WireEvent) => {
      if (e.type === 'done') {
        sub.close()
        resolve()
      }
    })
  })
  await c.send(id, text)
  await done
}

describe('BL-112 reply language API', () => {
  it('defaults to auto with no hint; the reported interface language turns it on for live sessions', async () => {
    const fake = fakeDeepSeek()
    const c = await boot(fake.fetch)
    expect(await c.replyLanguage()).toEqual({ setting: 'auto', settingsFile: path.join(home, '.ode', 'settings.json') })
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    await turn(c, id, 'one')
    expect(fake.systems.at(-1)).not.toContain('Language: The user')
    const r = await c.setReplyLanguage({ uiLocale: 'zh-Hans-CN' })
    expect(r).toMatchObject({ setting: 'auto', uiLocale: 'zh-CN', effective: { tag: 'zh-CN', source: 'ui', name: 'Simplified Chinese (简体中文)' } })
    // the UI locale is not saved
    expect(fs.existsSync(r.settingsFile)).toBe(false)
    await turn(c, id, 'two')
    expect(fake.systems.at(-1)).toContain("Language: The user's interface is in Simplified Chinese")
    // English interface → no hint again
    expect((await c.setReplyLanguage({ uiLocale: 'en-US' })).effective).toBeUndefined()
    await turn(c, id, 'three')
    expect(fake.systems.at(-1)).not.toContain('Language: The user')
  })

  it('saves a fixed language or match in the user settings file and applies it to new and live sessions', async () => {
    const fake = fakeDeepSeek()
    const c = await boot(fake.fetch, 'zh-CN')
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    let r = await c.setReplyLanguage({ replyLanguage: 'en' })
    expect(r).toMatchObject({ setting: 'en', uiLocale: 'zh-CN', effective: { tag: 'en', source: 'setting' } })
    expect(JSON.parse(fs.readFileSync(r.settingsFile, 'utf8'))).toEqual({ replyLanguage: 'en' })
    await turn(c, id, 'one')
    expect(fake.systems.at(-1)).toContain('The user asked for replies in English')
    r = await c.setReplyLanguage({ replyLanguage: 'match' })
    expect(r.effective).toBeUndefined()
    const id2 = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    await turn(c, id2, 'two')
    expect(fake.systems.at(-1)).not.toContain('Language: The user')
    r = await c.setReplyLanguage({ replyLanguage: null })
    expect(r).toMatchObject({ setting: 'auto', effective: { tag: 'zh-CN', source: 'ui' } })
    expect(JSON.parse(fs.readFileSync(r.settingsFile, 'utf8'))).toEqual({})
  })

  it('reports a folder that pins its own language', async () => {
    const c = await boot(fakeDeepSeek().fetch, 'zh-CN')
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ replyLanguage: 'en' }))
    expect(await c.replyLanguage(dir)).toMatchObject({ setting: 'auto', project: 'en', effective: { tag: 'en', source: 'setting' } })
    expect((await c.replyLanguage()).project).toBeUndefined()
  })

  it('rejects bad values and unknown fields', async () => {
    const c = await boot(fakeDeepSeek().fetch)
    await expect(c.setReplyLanguage({ replyLanguage: 'chinese please' })).rejects.toMatchObject({ status: 400 })
    await expect(c.setReplyLanguage({ uiLocale: 'C' })).rejects.toMatchObject({ status: 400 })
    await expect(c.setReplyLanguage({ replyLanguage: 'en', model: 'x' } as any)).rejects.toThrow(/only replyLanguage and uiLocale/)
    expect(fs.existsSync(path.join(home, '.ode', 'settings.json'))).toBe(false)
  })
})
