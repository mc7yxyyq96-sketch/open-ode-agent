import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSession, GOAL_HISTORY_MAX, MemorySessionStore, newGoalRecord, normalizeGoal, ScriptedMockModel, withPastGoal, type AgentEvent } from '../src'

// goal history: a new goal in the same session keeps the earlier one in meta.pastGoals

async function drain(gen: AsyncGenerator<AgentEvent>) {
  for await (const _ of gen);
}

describe('goal history', () => {
  it('a second goal moves the first into meta.pastGoals', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-goal-hist-'))
    const store = new MemorySessionStore()
    const model = new ScriptedMockModel({ turns: [[{ text: 'first done' }], [{ text: 'second done' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', store })
    await drain(s.runGoal({ objective: 'first', criteria: [], checks: ['true'] }))
    expect(store.get(s.id)!.meta.pastGoals).toBeUndefined()
    expect(s.pastGoals()).toEqual([])
    const first = store.get(s.id)!.meta.goal!
    await drain(s.runGoal({ objective: 'second', criteria: [], checks: ['true'] }))
    const meta = store.get(s.id)!.meta
    expect(meta.goal!.objective).toBe('second')
    expect(meta.pastGoals).toHaveLength(1)
    expect(meta.pastGoals![0]).toMatchObject({ id: first.id, objective: 'first', status: 'passed' })
    expect(meta.pastGoals![0].rounds).toHaveLength(1)
    // BL-029f: the session API returns a copy of the history (oldest first)
    const past = s.pastGoals()
    expect(past.map((g) => g.objective)).toEqual(['first'])
    past.pop()
    expect(s.pastGoals()).toHaveLength(1)
  })

  it('withPastGoal keeps order, drops duplicates and caps the list', () => {
    const g = (o: string) => newGoalRecord(normalizeGoal({ objective: o, criteria: [], checks: ['true'] }), 'auto')
    const a = g('a')
    const b = g('b')
    expect(withPastGoal(undefined, a).map((x) => x.objective)).toEqual(['a'])
    expect(withPastGoal([a, b], { ...a, status: 'passed' }).map((x) => [x.objective, x.status])).toEqual([['b', 'working'], ['a', 'passed']])
    let list: ReturnType<typeof withPastGoal> = []
    for (let i = 0; i < GOAL_HISTORY_MAX + 5; i++) list = withPastGoal(list, g(`g${i}`))
    expect(list).toHaveLength(GOAL_HISTORY_MAX)
    expect(list[0].objective).toBe('g5')
  })
})
