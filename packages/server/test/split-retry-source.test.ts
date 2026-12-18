import { MemorySessionStore, type SplitTaskState } from '@ode/core'
import { describe, expect, it } from 'vitest'
import { splitSources } from '../src/split-retry-source'

const sha = (index: number) => String(index + 1).repeat(40)
const first = ['Price', 'Delivery'].map(description => ({ description, prompt: 'Initial ' + description, subagent_type: 'build' }))

function task(index: number, wave: number, from: number[] = []): SplitTaskState {
  return {
    id: 'development:' + index, description: 'Assignment ' + index, prompt: 'Work ' + index, subagent_type: 'build',
    status: 'done', branch: 'agent/split-work-' + index, files: 1, cleaned: true, tests: 'not-run',
    wave, from: from.map(i => 'development:' + i), tips: from.map(sha), headSha: sha(index), baseSha: sha(from.length === 1 ? from[0]! : 8),
  }
}
const graph = () => [task(0, 1), task(1, 1), task(2, 2, [0, 1]), task(3, 2), task(4, 3, [2])]

function snapshot(tasks: SplitTaskState[], adaptive = true, outputAdaptive = true, reserve = ['Document'], duplicate = false) {
  const store = new MemorySessionStore()
  store.create({ id: 'parent', cwd: '/project', model: 'mock/local', createdAt: new Date().toISOString() })
  const pair = { toolCallId: 'development', toolName: 'Split' }
  const input = JSON.stringify({ tasks: first, adaptive, reserve, concurrency: 2 })
  const value = 'Error: ' + JSON.stringify({ tasks, adaptive: outputAdaptive }) + '\n\nA background job finished.'
  store.append('parent',
    { role: 'assistant', content: [{ type: 'tool-call', ...pair, input }] },
    { role: 'tool', content: [{ type: 'tool-result', ...pair, output: { type: 'text', value } }] },
  )
  if (duplicate) store.append('parent', { role: 'tool', content: [{ type: 'tool-result', ...pair, output: { type: 'text', value } }] })
  return splitSources(store.get('parent')!).get(pair.toolCallId)
}

describe('adaptive Split history', () => {
  it('uses the original initial briefs, admits ordered follow-ups and fingerprints the graph', () => {
    const source = snapshot(graph())!
    expect(source.adaptive).toBe(true)
    expect(source.tasks.size).toBe(5)
    expect(source.tasks.get('development:0')).toMatchObject({ ...first[0], wave: 1, from: [], eligible: true })
    expect(source.tasks.get('development:2')).toMatchObject({
      description: 'Assignment 2', prompt: 'Work 2', subagent_type: 'build', wave: 2,
      from: ['development:0', 'development:1'], tips: [sha(0), sha(1)], headSha: sha(2), eligible: true,
    })
    expect(source.tasks.get('development:3')).toMatchObject({ wave: 2, from: [], eligible: true })
    expect(source.tasks.get('development:4')).toMatchObject({ wave: 3, from: ['development:2'] })
    expect(snapshot(graph())?.fingerprint).toBe(source.fingerprint)
    expect(snapshot(graph(), true, true, [])?.fingerprint).not.toBe(source.fingerprint)
    const edited = graph()
    edited[2]!.prompt = 'Different assignment'
    expect(snapshot(edited)?.fingerprint).not.toBe(source.fingerprint)
  })

  it('keeps failed assignments without a checkout but never uses them as dependencies', () => {
    const tasks = graph()
    Object.assign(tasks[2]!, { status: 'failed', branch: undefined, baseSha: undefined, headSha: undefined, files: undefined, cleaned: undefined })
    expect(snapshot(tasks)).toBeUndefined()
    tasks.pop()
    expect(snapshot(tasks)?.tasks.get('development:2')).toMatchObject({ prompt: 'Work 2', eligible: false })
    expect(snapshot(tasks)?.tasks.get('development:3')).toMatchObject({ eligible: true })
  })

  it('rejects mismatched markers, unknown or repeated dependencies, new roles and malformed snapshots', () => {
    expect(snapshot(graph(), true, true, [], true)).toBeUndefined()
    expect(snapshot(graph(), false)).toBeUndefined()
    expect(snapshot([task(0, 1), task(1, 1), task(2, 2), task(3, 2), task(4, 2), task(5, 2)])).toBeUndefined()
    const changed = graph()
    changed[4]!.baseSha = sha(0)
    expect(snapshot(changed)).toBeUndefined()
    const independent = graph()
    independent[3]!.baseSha = sha(0)
    expect(snapshot(independent)).toBeUndefined()
    expect(snapshot(graph(), true, false)).toBeUndefined()
    expect(snapshot([...graph(), task(5, 3), task(6, 3)])).toBeUndefined()
    const invalid = [
      { id: 'other:2' }, { branch: 'agent/split-work-0' }, { branch: 'refs/heads/main' },
      { wave: 3 }, { wave: 1 }, { wave: 0 }, { wave: 4 }, { wave: 1.3 },
      { subagent_type: 'review' }, { subagent_type: undefined }, { prompt: '' }, { prompt: 'a'.repeat(30_001) },
      { from: ['other:0'], tips: [sha(0)] }, { from: ['development:3'], tips: [sha(3)] },
      { from: ['development:0', 'development:0'], tips: [sha(0), sha(0)] },
      { from: ['development:1', 'development:0'], tips: [sha(1), sha(0)] },
      { tips: [sha(1), sha(0)] }, { tips: [] }, { headSha: 'branch-name' }, { baseSha: 'a'.repeat(39) },
    ]
    for (const patch of invalid) {
      const rows = graph()
      Object.assign(rows[2]!, patch)
      expect(snapshot(rows), JSON.stringify(patch).slice(0, 64)).toBeUndefined()
    }
    for (const patch of [{ status: 'failed' }, { cleaned: false }, { files: 0 }, { baseSha: sha(0) }]) {
      const rows = graph()
      Object.assign(rows[0]!, patch)
      expect(snapshot(rows), JSON.stringify(patch)).toBeUndefined()
    }
  })
})
