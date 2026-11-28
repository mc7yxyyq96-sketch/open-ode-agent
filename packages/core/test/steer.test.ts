import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession, ScriptedMockModel, type AgentEvent, type MockScript } from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steer-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n')
})

const userTexts = (prompt: any[]) =>
  prompt.filter((m) => m.role === 'user').map((m) => m.content.map((p: any) => (p.type === 'text' ? p.text : '')).join(''))

describe('steering a running turn', () => {
  it('a steer message reaches the next model request, after the tool results', async () => {
    const script: MockScript = {
      turns: [
        [{ text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }],
        [{ text: 'Switching to TypeScript as you asked.' }],
      ],
    }
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    expect(() => s.steer('too early')).toThrow(/no turn is running/)
    const events: AgentEvent[] = []
    let id = ''
    for await (const e of s.send('summarize a.txt')) {
      events.push(e)
      if (e.type === 'tool.call') {
        id = s.steer('  actually, use TypeScript  ')
        expect(s.pendingSteers()).toMatchObject([{ id, text: 'actually, use TypeScript' }])
      }
    }
    expect(model.calls).toHaveLength(2)
    expect(userTexts(model.calls[0].prompt as any[])).toEqual(['summarize a.txt'])
    const second = model.calls[1].prompt as any[]
    expect(userTexts(second)).toEqual(['summarize a.txt', 'actually, use TypeScript'])
    // the steer comes after the tool result, so the tool-call/result pair stays intact
    expect(second.map((m) => m.role).slice(-3)).toEqual(['assistant', 'tool', 'user'])
    const applied = events.find((e) => e.type === 'steer.applied') as any
    expect(applied).toEqual({ type: 'steer.applied', ids: [id], text: 'actually, use TypeScript', index: 3 })
    const types = events.map((e) => e.type)
    expect(types.indexOf('tool.result')).toBeLessThan(types.indexOf('steer.applied'))
    expect(types.indexOf('steer.applied')).toBeLessThan(types.lastIndexOf('step.start'))
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(s.pendingSteers()).toEqual([])
    expect(s.messages().filter((m) => m.role === 'user')).toHaveLength(2)
  })

  it('a steer during the final answer keeps the turn going for one more step; several merge into one message', async () => {
    const model = new ScriptedMockModel([{ text: 'Here is the answer.' }], { chunkDelayMs: 1 })
    const s = createSession({ model, cwd: dir, skillDirs: [] })
    const events: AgentEvent[] = []
    for await (const e of s.send('hi')) {
      events.push(e)
      if (e.type === 'message.delta' && !s.pendingSteers().length && !events.some((x) => x.type === 'steer.applied')) {
        s.steer('also mention the date')
        s.steer('and keep it short')
      }
    }
    expect(model.calls).toHaveLength(2)
    expect(userTexts(model.calls[1].prompt as any[])).toEqual(['hi', 'also mention the date\n\nand keep it short'])
    const applied = events.filter((e) => e.type === 'steer.applied')
    expect(applied).toHaveLength(1)
    expect((applied[0] as any).ids).toHaveLength(2)
    // the mock echoes the latest user message: the model really answered the steer
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text).at(-1)).toContain('and keep it short')
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('cancelSteer withdraws a message before delivery', async () => {
    const model = new ScriptedMockModel([{ text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { text: 'Done.' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const events: AgentEvent[] = []
    for await (const e of s.send('go')) {
      events.push(e)
      if (e.type === 'tool.call') {
        const id = s.steer('never mind')
        expect(s.cancelSteer(id)?.text).toBe('never mind')
        expect(s.cancelSteer(id)).toBeUndefined()
      }
    }
    expect(events.some((e) => e.type === 'steer.applied')).toBe(false)
    expect(userTexts(model.calls[1].prompt as any[])).toEqual(['go'])
  })

  it('stopping the turn hands undelivered steers back (steer.unapplied before done)', async () => {
    const model = new ScriptedMockModel([{ text: 'Editing.', toolCalls: [{ name: 'Write', input: { file_path: 'b.txt', content: 'x' } }] }, { text: 'Done.' }])
    const s = createSession({ model, cwd: dir, skillDirs: [] }) // default mode: Write asks
    const ac = new AbortController()
    const events: AgentEvent[] = []
    for await (const e of s.send('write b', { signal: ac.signal })) {
      events.push(e)
      if (e.type === 'permission.request') {
        s.steer('use c.txt instead')
        ac.abort()
      }
    }
    const types = events.map((e) => e.type)
    expect(types.slice(-2)).toEqual(['steer.unapplied', 'done'])
    expect((events.at(-2) as any).items.map((x: any) => x.text)).toEqual(['use c.txt instead'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'aborted' })
    expect(s.pendingSteers()).toEqual([])
    expect(() => s.steer('late')).toThrow(/no turn is running/)
    expect(s.messages().filter((m) => m.role === 'user')).toHaveLength(1)
  })
})
