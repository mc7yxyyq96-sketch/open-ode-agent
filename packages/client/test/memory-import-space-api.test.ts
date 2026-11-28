import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-MODE-7 + BL-166 over the API: Settings → Memory → Export on one computer, Import on another keeps
// "Used in: Assistant chats / Coding chats" (JSON and Markdown)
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
const boot = async () => {
  const s = await startServer({ home: tmp('mem-space-api-'), env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

describe('memory export → import keeps Assistant / Coding chats over the API', () => {
  it('JSON and Markdown files both bring each memory back to its kind of chat', async () => {
    const a = await boot()
    await a.addMemory({ text: 'My son starts school at 8:00', space: 'assistant' })
    await a.addMemory({ text: 'Prefer small commits', space: 'coding' })
    await a.addMemory({ text: 'Answer in Chinese' })
    const spaces = async (c: AgentClient) => Object.fromEntries((await c.memory()).memories.map((m) => [m.text, m.space ?? 'both']))
    const want = { 'My son starts school at 8:00': 'assistant', 'Prefer small commits': 'coding', 'Answer in Chinese': 'both' }
    expect(await spaces(a)).toEqual(want)

    const b = await boot()
    const json = await b.importMemories({ text: JSON.stringify(await a.exportMemories()) })
    expect(json.added).toHaveLength(3)
    expect(await spaces(b)).toEqual(want)

    const c = await boot()
    const md = await a.exportMemoriesMarkdown()
    expect(md.markdown).toContain('## Assistant chats')
    await c.importMemories({ text: md.markdown })
    expect(await spaces(c)).toEqual(want)
  })
})
