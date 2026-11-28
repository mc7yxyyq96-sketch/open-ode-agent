// BL-309: smaller tool definitions (P2): the schema copy sent to the model drops keywords that only cost tokens
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { afterAll, describe, expect, it } from 'vitest'
import { MemorySessionStore } from '../src/session/store'
import { ScriptedMockModel } from '../src/provider/mock'
import { createSession } from '../src/loop'
import { toolJsonSchema } from '../src/engine/helpers'
import { slimSchema } from '../src/engine/slim-schema'
import { defineTool } from '../src/tools'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'))
  dirs.push(d)
  return d
}

describe('slimSchema', () => {
  it('drops additionalProperties:false, safe-int bounds and minLength/minItems 1; keeps real limits', () => {
    const full = z.toJSONSchema(z.object({ a: z.string().min(1), n: z.number().int().positive().max(50), m: z.number().int(), list: z.array(z.string()).min(1).max(3), t: z.string().min(2) })) as any
    const out = slimSchema(full) as any
    expect(JSON.stringify(full)).toContain('additionalProperties')
    expect(JSON.stringify(out)).not.toContain('additionalProperties')
    expect(JSON.stringify(out)).not.toContain('9007199254740991')
    expect(out.properties.a).toEqual({ type: 'string' })
    expect(out.properties.n).toMatchObject({ type: 'integer', minimum: 1, maximum: 50 })
    expect(out.properties.n.exclusiveMinimum).toBeUndefined()
    expect(out.properties.list).toMatchObject({ type: 'array', maxItems: 3 })
    expect(out.properties.list.minItems).toBeUndefined()
    expect(out.properties.t.minLength).toBe(2)
    expect(out.required).toEqual(full.required)
  })

  it('does not change the original and keeps a property named like a keyword', () => {
    const full = { type: 'object', properties: { additionalProperties: { type: 'boolean' }, minLength: { type: 'string', minLength: 1 } }, required: ['additionalProperties'], additionalProperties: false }
    const copy = JSON.parse(JSON.stringify(full))
    const out = slimSchema(full) as any
    expect(full).toEqual(copy)
    expect(Object.keys(out.properties)).toEqual(['additionalProperties', 'minLength'])
    expect(out.additionalProperties).toBeUndefined()
    expect(out.properties.minLength).toEqual({ type: 'string' })
  })

  it('exclusiveMinimum 0 on a plain number (not an integer) is kept', () => {
    const out = slimSchema(z.toJSONSchema(z.object({ x: z.number().positive() })) as any) as any
    expect(out.properties.x.exclusiveMinimum).toBe(0)
  })

  it('toolJsonSchema slims zod-made schemas but leaves a hand-written jsonSchema (MCP) alone', () => {
    const raw = { type: 'object', properties: { q: { type: 'string', minLength: 1 } }, additionalProperties: false }
    const mcp = defineTool({ name: 'M', description: 'm', inputSchema: z.any(), jsonSchema: raw, subject: () => ({ tool: 'M', kind: 'read', paths: [] }), execute: async () => ({ output: '' }) } as any)
    expect(toolJsonSchema(mcp)).toBe(raw)
    const own = defineTool({ name: 'Z', description: 'z', inputSchema: z.object({ q: z.string().min(1) }), subject: () => ({ tool: 'Z', kind: 'read', paths: [] }), execute: async () => ({ output: '' }) } as any)
    expect(toolJsonSchema(own)).toEqual({ type: 'object', properties: { q: { type: 'string' } }, required: ['q'] })
  })
})

describe('tool definitions sent to the model', () => {
  it('stay small, keep every property and required name of the zod schema, and the order is stable', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'a' }], [{ text: 'b' }]] })
    const s = createSession({ model, cwd: tmp(), skillDirs: [], store: new MemorySessionStore(), sessionId: 's', permissionMode: 'bypassPermissions', deferCodeTools: false } as never)
    for (const q of ['one', 'two']) for await (const _ of s.send(q));
    const tools = model.calls[0]!.tools as Array<{ name: string; description: string; inputSchema: any }>
    expect(tools.length).toBeGreaterThanOrEqual(20)
    // budget: 25,054 chars (6,270 tokens) before BL-309; do not creep back up
    expect(JSON.stringify(tools).length).toBeLessThanOrEqual(21_000)
    expect(JSON.stringify(model.calls[1]!.tools)).toBe(JSON.stringify(tools))
    for (const t of tools) {
      expect(t.description.length, t.name).toBeLessThanOrEqual(2100)
      expect(JSON.stringify(t.inputSchema), t.name).not.toContain('9007199254740991')
      expect(JSON.stringify(t.inputSchema), t.name).not.toContain('additionalProperties')
      expect(t.inputSchema.type, t.name).toBe('object')
    }
    const task = tools.find((t) => t.name === 'Task')!
    expect(Object.keys(task.inputSchema.properties).sort()).toEqual(['acceptance', 'agent', 'depends_on', 'description', 'gate', 'id', 'model', 'prompt', 'run_in_background', 'stage', 'subagent_type', 'write_scope'])
    expect(task.inputSchema.required).toEqual(['description', 'prompt', 'subagent_type'])
    expect(task.description).toContain('DAG')
    expect(task.description).toContain('run_in_background')
  })
})
