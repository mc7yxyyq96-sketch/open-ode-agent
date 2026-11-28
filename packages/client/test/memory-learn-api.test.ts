import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, type ChatState } from '../src'

// BL-115a: memory suggestions, pins, export and Recall over the API

const servers: RunningServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
async function boot(home: string, script: unknown) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  const events: WireEvent[] = []
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('memory suggestions over the API (BL-115a)', () => {
  it('a turn suggests; the chat shows it; accept / reject / pin / export / recall', async () => {
    const home = tmp('mem-learn-home-')
    const dir = tmp('mem-learn-')
    const c = await boot(home, { turns: [[{ text: 'Got it.' }], [{ text: 'Sure.' }], [{ text: 'ok' }]] })
    const r0 = await c.memory(dir)
    expect(r0).toMatchObject({ autoLearn: true, candidates: [] })
    const s = await c.createSession({ cwd: dir, provider: 'mock' })
    const id = s.meta.id
    let done = until(c, id, 'done')
    await c.send(id, 'From now on I prefer tabs over spaces. This repo uses Vitest.')
    const ev = await done
    const sug = ev.find((e) => e.type === 'memory.suggested') as any
    expect(sug.items.map((i: any) => [i.text, i.scope])).toEqual([
      ['From now on I prefer tabs over spaces', 'user'],
      ['This repo uses Vitest', 'project'],
    ])
    // the chat state gets a 'memory' item
    let st: ChatState = emptyState()
    for (const e of ev) st = applyEvent(st, e)
    expect(st.items.find((i) => i.kind === 'memory')).toMatchObject({ kind: 'memory', items: [{ text: 'From now on I prefer tabs over spaces' }, { text: 'This repo uses Vitest' }] })

    const r1 = await c.memory(dir)
    expect(r1.memories).toEqual([])
    expect(r1.candidates.map((x) => [x.text, x.active])).toEqual([
      ['From now on I prefer tabs over spaces', true],
      ['This repo uses Vitest', true],
    ])
    const [tabs, vitest] = r1.candidates
    const acc = await c.acceptMemoryCandidate(tabs.id, { text: 'Prefer tabs over spaces' })
    expect(acc.memory).toMatchObject({ text: 'Prefer tabs over spaces', source: 'learned', scope: 'user', sessionId: id })
    expect(await fail(c.acceptMemoryCandidate(tabs.id))).toMatch(/No such suggestion/)
    expect(await fail(c.acceptMemoryCandidate(vitest.id, { scope: 'team' as any }))).toMatch(/scope/)
    expect(await c.rejectMemoryCandidate(vitest.id)).toEqual({ ok: true })
    expect(await fail(c.rejectMemoryCandidate(vitest.id))).toMatch(/No such suggestion/)

    // pin / tags
    const pinned = await c.pinMemory(acc.memory.id, true)
    expect(pinned.memory).toMatchObject({ pinned: true })
    expect((await c.updateMemory(acc.memory.id, { tags: ['Style', 'editor'] })).memory.tags).toEqual(['style', 'editor'])
    expect(await fail(c.updateMemory(acc.memory.id, { pinned: 'yes' as any }))).toMatch(/pinned must be/)

    // export + recall
    const ex = await c.exportMemories()
    expect(ex.memories.map((m) => m.text)).toEqual(['Prefer tabs over spaces'])
    expect(ex.candidates).toEqual([])
    const hits = await c.recallMemories('tabs indentation', { cwd: dir })
    expect(hits.hits[0].memory.text).toBe('Prefer tabs over spaces')

    // opt out for one message; the rejected idea is not suggested again
    done = until(c, id, 'done')
    await c.send(id, 'I always want short answers.', undefined, undefined, { remember: false })
    expect((await done).some((e) => e.type === 'memory.suggested')).toBe(false)
    done = until(c, id, 'done')
    await c.send(id, 'This repo uses Vitest.')
    expect((await done).some((e) => e.type === 'memory.suggested')).toBe(false)
    expect((await c.memory(dir)).candidates).toEqual([])
  })

  it('autoLearn setting: saved next to enabled; new sessions stop suggesting', async () => {
    const home = tmp('mem-learn-home-')
    const dir = tmp('mem-learn-')
    const c = await boot(home, { turns: [[{ text: 'ok' }]] })
    expect(await c.setMemoryAutoLearn(false)).toEqual({ enabled: true, autoLearn: false, pastChats: true })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ memory: { autoLearn: false } })
    expect((await c.memory()).autoLearn).toBe(false)
    expect(await fail(c.setMemoryAutoLearn('no' as any))).toMatch(/autoLearn must be/)
    const s = await c.createSession({ cwd: dir, provider: 'mock' })
    const done = until(c, s.meta.id, 'done')
    await c.send(s.meta.id, 'From now on I prefer tabs over spaces.')
    expect((await done).some((e) => e.type === 'memory.suggested')).toBe(false)
    expect((await c.memory(dir)).candidates).toEqual([])
    expect(await c.clearMemoryCandidates()).toEqual({ removed: 0 })
  })
})
