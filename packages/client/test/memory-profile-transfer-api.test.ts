import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-352e: GET /api/memory/export (+ ?format=md) carries your profile; POST /api/memory/import brings it back
const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)
const boot = async (home: string) => {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

describe('memory export / import carry the profile over the API (BL-352e)', () => {
  it('exports the profile (JSON + Markdown) and imports it into another home: preview, merge, skip, replace', async () => {
    const a = await boot(tmp('mem-px-a-'))
    await a.addMemory({ text: 'I use pnpm', scope: 'user' })
    await a.saveMemoryProfile('- My name is Yuze\n- Answer in Chinese')
    const json = await a.exportMemories()
    expect(json.profile).toBe('- My name is Yuze\n- Answer in Chinese')
    const md = await a.exportMemoriesMarkdown()
    expect(md.profile).toBe(true)
    expect(md.markdown).toContain('## Your profile')

    const homeB = tmp('mem-px-b-')
    const b = await boot(homeB)
    await b.saveMemoryProfile('- Works at a bank')
    const dry = await b.importMemories({ text: JSON.stringify(json), dryRun: true })
    expect(dry.profile).toMatchObject({ action: 'merged', lines: 2 })
    expect((await b.memoryProfile()).text).toBe('- Works at a bank')
    const r = await b.importMemories({ text: md.markdown })
    expect(r.added.map((m) => m.text)).toEqual(['I use pnpm'])
    expect(r.profile?.action).toBe('merged')
    expect((await b.memoryProfile()).text).toBe('- Works at a bank\n\n- My name is Yuze\n- Answer in Chinese')
    expect((await b.importMemories({ text: JSON.stringify(json), profile: 'skip' })).profile?.action).toBe('skipped')
    expect((await b.importMemories({ text: JSON.stringify(json), profile: 'replace' })).profile?.action).toBe('replaced')
    expect((await b.memoryProfile()).text).toBe('- My name is Yuze\n- Answer in Chinese')
    expect(await fail(b.importMemories({ text: JSON.stringify(json), profile: 'wipe' as any }))).toMatch(/merge, replace or skip/)
  })
})
