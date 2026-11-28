// BL-340b: the memory / lessons state (engine/learn.ts) and the goal / sub-agent modules split out of the loop
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLearning } from '../src/engine/learn'
import { addMemory } from '../src/memory'
import { MemorySessionStore } from '../src/session/store'
import { ToolRegistry } from '../src/tools'
import type { SessionOptions } from '../src/engine/types'

const dirs: string[] = []
const home = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const make = (extra: Partial<SessionOptions> = {}) => {
  const h = home()
  const registry = new ToolRegistry([])
  const l = createLearning({ o: { model: 'mock', cwd: h, home: h, memory: true, ...extra } as SessionOptions, id: 's1', store: new MemorySessionStore(), registry })
  return { h, registry, l }
}

describe('engine/learn.ts', () => {
  it('registers memory tools when memory is on and hides them when switched off', () => {
    const { registry, l } = make()
    expect(l.memoryOn).toBe(true)
    expect(registry.get('Remember')).toBeDefined()
    expect(l.toolOff('Remember')).toBe(false)
    l.want({ memory: false })
    expect(l.pending).toBe(true)
    expect(l.memory).toBe(false) // clients see the pending value
    expect(l.memoryOn).toBe(true) // still on until the next step applies it
    expect(l.applySwitch()).toEqual({ changed: expect.arrayContaining(['memory']) })
    expect(l.memoryOn).toBe(false)
    expect(l.toolOff('Remember')).toBe(true)
    expect(l.applySwitch()).toBeUndefined()
  })

  it('a sub-agent (agentPreamble) never learns', () => {
    const { registry, l } = make({ agentPreamble: 'x' })
    expect(l.memoryOn).toBe(false)
    expect(registry.get('Remember')).toBeUndefined()
    l.want({ memory: true })
    expect(l.applySwitch()).toBeUndefined()
  })


  it('promptStale notices a memory saved after the prompt was built, and refresh reports it', () => {
    const { h, l } = make()
    l.capture()
    expect(l.promptStale()).toBe(false)
    addMemory(h, { text: 'prefers tabs', scope: 'user', source: 'user' } as Parameters<typeof addMemory>[1])
    expect(l.promptStale()).toBe(true)
    let rebuilt = 0
    const events = [...l.refresh(() => { rebuilt++; l.capture() })]
    expect(rebuilt).toBe(1)
    expect(events.map((e) => e.type)).toEqual(['memory.refreshed'])
    expect(l.promptStale()).toBe(false)
    expect([...l.refresh(() => { rebuilt++ })]).toEqual([])
    expect(rebuilt).toBe(1)
  })

  it('refresh emits learning.switched when the switch lands mid-turn', () => {
    const { l } = make()
    l.capture()
    l.want({ memory: false })
    const events = [...l.refresh(() => { l.capture() })]
    expect(events).toEqual([expect.objectContaining({ type: 'learning.switched', memory: false, experience: false, changed: ['memory', 'experience'] })])
  })
})
