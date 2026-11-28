// t261u follow-up: every connected model is listed. A DeepSeek / OpenAI / Anthropic connection whose key sits in its own
// variable (`agent connections key DeepSeek --env MY_DS_KEY`) counted as connected in Settings (key: env) but its built-in
// provider stayed unavailable (only DEEPSEEK_API_KEY was looked at), so the picker hid it and calls had no key.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type RunningServer, startServer } from '../src'

describe('a built-in connection with its key in its own variable', () => {
  const servers: RunningServer[] = []
  afterEach(async () => {
    for (const s of servers.splice(0)) await s.close()
  })
  it('is available in /api/config and offered in /api/model-choices', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ownkey-'))
    const at = '2026-11-12T08:00:00.000Z'
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.ode', 'connections.json'),
      JSON.stringify({ version: 1, connections: [{ id: 'ds-1', name: 'DeepSeek', preset: 'deepseek', protocol: 'openai-chat', baseURL: 'https://api.deepseek.com/v1', keyEnv: 'MY_DS_KEY', models: [{ id: 'deepseek-v4-pro', enabled: true }], enabled: true, createdAt: at, updatedAt: at }] }),
    )
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { MY_DS_KEY: 'sk-test-own-variable-0000' } })
    servers.push(s)
    const get = async (p: string) => (await fetch(s.url + p, { headers: { authorization: `Bearer ${s.token}` } })).json() as Promise<any>
    const ds = (await get('/api/config')).providers.find((p: any) => p.id === 'deepseek')
    expect(ds.connection?.id).toBe('ds-1')
    expect(ds.available).toBe(true)
    expect(ds.models).toEqual(['deepseek-v4-pro'])
    expect((await get('/api/model-choices')).choices.map((c: any) => c.provider)).toContain('deepseek')
    expect(JSON.stringify(await get('/api/config'))).not.toContain('sk-test-own-variable')
  })
})
