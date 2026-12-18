import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createSession, defineTool, deleteMemory, loadMemoryFile, markMemoryReviewed, MEMORY_PROMPT_SHOWN, promptMemories,
  saveMemoryFile, ScriptedMockModel, updateMemory, type AgentEvent, type MemoryItem,
} from '../src'

let home: string
let cwd: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-recall-'))
  cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const item = (id: string, text: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({
  id, text, scope: 'user', source: 'user', createdAt: '2026-11-08T03:00:00Z', ...extra,
})
const recent = () => Array.from({ length: MEMORY_PROMPT_SHOWN }, (_, i) => item('n' + i, 'Format preference ' + i, { uses: 10 }))
const seed = (...old: MemoryItem[]) => saveMemoryFile(home, { memories: [...old, ...recent()], candidates: [], rejected: [] })
const options = () => ({ home, cwd, memory: true, memoryAutoLearn: false, experience: false, skillDirs: [] })
const system = (model: ScriptedMockModel, index: number) => model.calls[index]!.prompt.find((p) => p.role === 'system')!.content
async function run(events: AsyncIterable<AgentEvent>) {
  const seen: AgentEvent[] = []
  for await (const e of events) seen.push(e)
  expect(seen.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  return seen.filter((e) => e.type === 'memory.refreshed')
}

describe('request-specific memory selection', () => {
  it('keeps pins, prefers project matches in ties and respects order and size', () => {
    const project = item('project', '报价采用含税价', { scope: 'project', project: cwd })
    const pin = item('pin', '默认输出中文', { pinned: true })
    const global = item('global', '报价注明汇率', { createdAt: '2026-12-10' })
    const items = [project, pin, global, ...recent()]
    expect(promptMemories(items, 2, '比较报价').shown).toEqual([project, pin])
    expect(promptMemories(items, 1, '报价').shown).toEqual([pin])
    expect(promptMemories(items, 0, '报价').shown).toEqual([])
    expect(promptMemories(items, 5, 'unrelated')).toEqual(promptMemories(items, 5))
    const matches = Array.from({ length: 20 }, (_, i) => item('q' + i, '报价 ' + i))
    const selection = promptMemories([...matches, ...recent()], undefined, '报价')
    expect(selection.shown).toHaveLength(MEMORY_PROMPT_SHOWN)
    expect(selection.shown.filter((m) => m.id.startsWith('q'))).toHaveLength(6)
    expect(selection.hidden).toBe(20)
  })

  it('uses the current visible request from the first call and switches topics without changing usage or crossing scopes', async () => {
    seed(
      item('project', '钣金机箱的采购交期上限为 16 天', { scope: 'project', project: cwd }),
      item('tagged', 'Use the staging database', { tags: ['postgres'], source: 'learned' }),
      item('sibling', '钣金机箱其他项目记录', { scope: 'project', project: cwd + '-other' }),
      item('personal', '钣金机箱个人记录', { space: 'assistant', project: cwd }),
      item('auto', '钣金机箱自动交接', { source: 'learned', tags: ['auto-project'] }),
      item('unreviewed', '钣金机箱待审核记录', { source: 'agent' }),
    )
    const before = loadMemoryFile(home)
    const model = new ScriptedMockModel({ turns: [[{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]] })
    const s = createSession({ ...options(), model })
    await run(s.send('请比较钣金机箱的报价', { context: ['postgres'] }))
    expect(system(model, 0)).toContain('上限为 16 天 (this project)')
    expect(system(model, 0)).toContain('4 more saved memories')
    expect(system(model, 0)).not.toMatch(/其他项目记录|个人记录|自动交接|待审核记录|staging database/)
    await run(s.send('x'.repeat(10_000) + ' Postgres'))
    expect(system(model, 1)).toContain('staging database')
    expect(system(model, 1)).not.toContain('上限为 16 天')
    await run(s.send('Postgres'))
    expect(system(model, 2)).toBe(system(model, 1))
    expect(loadMemoryFile(home)).toEqual(before)
  })

  it('uses freshly reviewed facts and honors turn opt-outs, verbal opt-outs and disabling memory', async () => {
    seed(item('old', '电柜折弯钢板取 2mm', { source: 'agent' }))
    const model = new ScriptedMockModel({ turns: Array.from({ length: 6 }, () => [{ text: 'ok' }]) })
    const s = createSession({ ...options(), model, memoryAutoLearn: true })
    await run(s.send('电柜折弯'))
    expect(system(model, 0)).not.toContain('钢板取 2mm')
    markMemoryReviewed(home, 'old')
    await run(s.send('电柜折弯'))
    expect(system(model, 1)).toContain('钢板取 2mm')
    const before = loadMemoryFile(home)
    await run(s.send('电柜折弯', { dontRemember: true }))
    await run(s.send('电柜折弯', { remember: false }))
    await run(s.send('项目约定：电柜折弯要求，别记住这些'))
    s.setLearning({ memory: false })
    await run(s.send('电柜折弯'))
    for (const index of [2, 3, 4, 5]) expect(system(model, index)).not.toContain('钢板取 2mm')
    expect(system(model, 5)).not.toContain('<memory>')
    expect(loadMemoryFile(home)).toEqual(before)
  })

  it('reselects mid-turn after edits, pins and deletion even across equal timestamps', async () => {
    seed(item('fact', '供应商留档'), item('hidden', 'Always use local time'))
    const when = new Date('2026-12-12T00:00:00Z')
    const actions = [
      () => updateMemory(home, 'fact', { text: '采购交期 21 天' }, when),
      () => updateMemory(home, 'fact', { text: '采购交期 35 天' }, when),
      () => updateMemory(home, 'hidden', { pinned: true }),
      () => deleteMemory(home, 'fact'),
    ]
    const model = new ScriptedMockModel([...actions.map(() => ({ toolCalls: [{ name: 'Probe', input: {} }] })), { text: 'done' }])
    const tool = defineTool({
      name: 'Probe', kind: 'read', description: 'Check project status', inputSchema: z.object({}),
      subject: () => ({ tool: 'Probe', kind: 'read', paths: [] }),
      async execute() {
        actions.shift()!()
        return { output: 'ok' }
      },
    })
    const s = createSession({ ...options(), model, extraTools: [tool], loopGuard: false })
    const refreshed = await run(s.send('采购交期怎么定？'))
    expect(system(model, 0)).not.toContain('供应商留档')
    expect(system(model, 1)).toContain('采购交期 21 天')
    expect(system(model, 2)).toContain('采购交期 35 天')
    expect(system(model, 2)).not.toContain('采购交期 21 天')
    expect(system(model, 3)).toContain('Always use local time')
    expect(system(model, 4)).not.toContain('采购交期 35 天')
    expect(refreshed.map((e) => e.items[0].change)).toEqual(['edited', 'edited', 'edited', 'forgotten'])
  })
})
