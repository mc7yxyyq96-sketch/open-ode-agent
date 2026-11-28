// BL-309b: code-nav / LSP tool schemas stay out of the model list until LoadCodeTools
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  ScriptedMockModel,
  DEFERRED_CODE_TOOLS,
  LOAD_CODE_TOOLS,
  createDeferCodeTools,
  deferCodeToolsEnabled,
  type AgentEvent,
} from '../src'
import { estimateTokens } from '../src/context/compact'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-defer-'))
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export function hello() { return 1 }\n')
})
afterEach(() => {
  delete process.env.ODE_DEFER_CODE_TOOLS
  fs.rmSync(dir, { recursive: true, force: true })
})

async function drain(s: ReturnType<typeof createSession>, q: string) {
  const ev: AgentEvent[] = []
  for await (const e of s.send(q)) ev.push(e)
  return ev
}

function toolNames(model: ScriptedMockModel, call = 0) {
  return ((model.calls[call]!.tools ?? []) as Array<{ name: string }>).map((t) => t.name)
}

function toolsPayload(model: ScriptedMockModel, call = 0) {
  return JSON.stringify(model.calls[call]!.tools ?? [])
}

describe('deferCodeToolsEnabled', () => {
  it('is on for cloud coding, off for local / lean / explicit false / env 0', () => {
    expect(deferCodeToolsEnabled({})).toBe(true)
    expect(deferCodeToolsEnabled({ local: true })).toBe(false)
    expect(deferCodeToolsEnabled({ leanTools: true })).toBe(false)
    expect(deferCodeToolsEnabled({ deferCodeTools: false })).toBe(false)
    process.env.ODE_DEFER_CODE_TOOLS = '0'
    expect(deferCodeToolsEnabled({})).toBe(false)
  })
})

describe('createDeferCodeTools filter', () => {
  it('hides deferred names until load, then drops the loader', async () => {
    let loads = 0
    const d = createDeferCodeTools({ enabled: true, available: [...DEFERRED_CODE_TOOLS, 'Read', 'Grep'], onLoad: () => { loads++ } })
    expect(d.on).toBe(true)
    const before = d.filter([{ name: 'Read' }, { name: 'RepoMap' }, { name: 'Grep' }, { name: LOAD_CODE_TOOLS }])
    expect(before.map((t) => t.name)).toEqual(['Read', 'Grep', LOAD_CODE_TOOLS])
    const r = await d.tool.execute({} as never, { cwd: dir, readFiles: new Set() } as never)
    expect(r.isError).toBeFalsy()
    expect(loads).toBe(1)
    expect(d.loaded()).toBe(true)
    const after = d.filter([{ name: 'Read' }, { name: 'RepoMap' }, { name: 'Grep' }, { name: LOAD_CODE_TOOLS }])
    expect(after.map((t) => t.name)).toEqual(['Read', 'RepoMap', 'Grep'])
  })
})

describe('BL-309b session offers LoadCodeTools instead of 11 schemas', () => {
  it('first step: deferred tools absent, LoadCodeTools present; payload much smaller than full list', async () => {
    const full = new ScriptedMockModel({ turns: [[{ text: 'full' }]] })
    const def = new ScriptedMockModel({ turns: [[{ text: 'def' }]] })
    await drain(createSession({ model: full, cwd: dir, home: dir, skillDirs: [], deferCodeTools: false } as never), 'hi')
    await drain(createSession({ model: def, cwd: dir, home: dir, skillDirs: [] } as never), 'hi')
    const fullNames = toolNames(full)
    const defNames = toolNames(def)
    for (const n of DEFERRED_CODE_TOOLS) {
      expect(fullNames, n).toContain(n)
      expect(defNames, n).not.toContain(n)
    }
    expect(defNames).toContain(LOAD_CODE_TOOLS)
    expect(fullNames).not.toContain(LOAD_CODE_TOOLS)
    const fullChars = toolsPayload(full).length
    const defChars = toolsPayload(def).length
    expect(defChars).toBeLessThan(fullChars * 0.7)
    expect(defChars).toBeLessThan(14_000)
    expect(estimateTokens(toolsPayload(def))).toBeLessThan(estimateTokens(toolsPayload(full)) * 0.7)
  })

  it('after LoadCodeTools, deferred tools appear and stay; loader goes away', async () => {
    const model = new ScriptedMockModel({
      turns: [
        [{ toolCalls: [{ name: LOAD_CODE_TOOLS, input: { reason: 'need map' } }] }, { text: 'mapped' }],
        [{ text: 'again' }],
      ],
    })
    const s = createSession({ model, cwd: dir, home: dir, skillDirs: [] } as never)
    const ev = await drain(s, 'unlock')
    const ok = ev.find((e) => e.type === 'tool.result' && e.name === LOAD_CODE_TOOLS)
    expect(ok && ok.type === 'tool.result' && !ok.isError).toBeTruthy()
    expect(ok && ok.type === 'tool.result' && ok.output).toMatch(/RepoMap/)
    expect(toolNames(model, 0)).toContain(LOAD_CODE_TOOLS)
    expect(toolNames(model, 0)).not.toContain('RepoMap')
    expect(toolNames(model, 1)).toContain('RepoMap')
    expect(toolNames(model, 1)).toContain('CodeOutline')
    expect(toolNames(model, 1)).toContain('Diagnostics')
    expect(toolNames(model, 1)).not.toContain(LOAD_CODE_TOOLS)
    await drain(s, 'again')
    expect(toolNames(model, 2)).toContain('RepoMap')
    expect(toolNames(model, 2)).not.toContain(LOAD_CODE_TOOLS)
  })

  it('scripted CodeOutline still runs before unlock (registry keeps the tool)', async () => {
    const model = new ScriptedMockModel({
      turns: [[{ toolCalls: [{ name: 'CodeOutline', input: { path: 'a.ts' } }] }, { text: 'done' }]],
    })
    const s = createSession({ model, cwd: dir, home: dir, skillDirs: [] } as never)
    const ev = await drain(s, 'outline')
    const r = ev.find((e) => e.type === 'tool.result' && e.name === 'CodeOutline') as any
    expect(r?.isError).toBeFalsy()
    expect(r?.output).toMatch(/hello/)
    expect(toolNames(model, 0)).not.toContain('CodeOutline')
  })

  it('deferCodeTools:false and ODE_DEFER_CODE_TOOLS=0 restore the full list', async () => {
    const a = new ScriptedMockModel({ turns: [[{ text: 'a' }]] })
    await drain(createSession({ model: a, cwd: dir, home: dir, skillDirs: [], deferCodeTools: false } as never), 'a')
    expect(toolNames(a)).toContain('RepoMap')
    expect(toolNames(a)).not.toContain(LOAD_CODE_TOOLS)

    process.env.ODE_DEFER_CODE_TOOLS = '0'
    const b = new ScriptedMockModel({ turns: [[{ text: 'b' }]] })
    await drain(createSession({ model: b, cwd: dir, home: dir, skillDirs: [] } as never), 'b')
    expect(toolNames(b)).toContain('RepoMap')
    expect(toolNames(b)).not.toContain(LOAD_CODE_TOOLS)
  })

})

describe('BL-309b prompt text', () => {
  it('guidelines point at LoadCodeTools before unlock and list RepoMap after', async () => {
    const record: any[] = []
    const model = new ScriptedMockModel({
      turns: [
        [{ toolCalls: [{ name: LOAD_CODE_TOOLS, input: {} }] }],
        [{ text: 'ok' }],
      ],
      record,
    })
    await drain(createSession({ model, cwd: dir, home: dir, skillDirs: [] } as never), 'go')
    const sys = (o: any) => {
      const parts = (o.prompt ?? []).filter((m: any) => m.role === 'system')
      return parts.map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    }
    expect(sys(record[0])).toMatch(/LoadCodeTools/)
    expect(sys(record[0])).not.toMatch(/call RepoMap first/)
    expect(sys(record[1])).toMatch(/call RepoMap first/)
    expect(sys(record[1])).not.toMatch(/call LoadCodeTools once/)
  })
})

describe('slimSchema budget with deferral', () => {
  it('deferred coding list stays under 14k chars; full list (defer off) still under 21k', async () => {
    const def = new ScriptedMockModel({ turns: [[{ text: 'd' }]] })
    const full = new ScriptedMockModel({ turns: [[{ text: 'f' }]] })
    await drain(createSession({ model: def, cwd: dir, home: dir, skillDirs: [] } as never), 'd')
    await drain(createSession({ model: full, cwd: dir, home: dir, skillDirs: [], deferCodeTools: false } as never), 'f')
    expect(toolsPayload(def).length).toBeLessThanOrEqual(14_000)
    expect(toolsPayload(full).length).toBeLessThanOrEqual(21_000)
  })
})
