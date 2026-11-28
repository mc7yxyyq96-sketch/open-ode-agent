// BL-342-p15: state.ts split — the moved helpers are the same objects through state.ts and the package index,
// the internal hookItem stays private, and the new files never import state.ts at runtime (type-only, no cycle).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as client from '../src/index'
import * as state from '../src/state'
import * as goal from '../src/state-goal'
import * as lessons from '../src/state-lessons'
import * as tools from '../src/state-tools'

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')

describe('BL-342-p15 state.ts split', () => {
  it('re-exports every moved helper unchanged', () => {
    const moved = { ...lessons, ...goal, ...tools } as Record<string, unknown>
    const pub = Object.keys(moved).filter((k) => k !== 'hookItem')
    expect(pub.sort()).toEqual(['GOAL_STATUS_LABEL', 'QUESTION_TOOL', 'TASK_TOOL', 'describeHook', 'foldMemoryRefreshed', 'goalById', 'goalFailureCount', 'goalRunning', 'isBackgroundTask', 'parseQuestionOutput', 'parseTaskOutput', 'questionsOf', 'withPastGoal'])
    for (const k of pub) {
      expect((state as Record<string, unknown>)[k]).toBe(moved[k])
      expect((client as Record<string, unknown>)[k]).toBe(moved[k])
    }
  })

  it('keeps hookItem internal', () => {
    expect('hookItem' in state).toBe(false)
    expect('hookItem' in client).toBe(false)
    expect(tools.hookItem({ event: 'Stop', command: 'c', outcome: 'ok', exitCode: 0, durationMs: 1, extra: 1 })).toEqual({ event: 'Stop', command: 'c', outcome: 'ok', exitCode: 0, durationMs: 1 })
  })

  it('new files only import state.ts for types', () => {
    for (const f of ['state-goal.ts', 'state-lessons.ts', 'state-tools.ts']) {
      const text = fs.readFileSync(path.join(src, f), 'utf8')
      for (const line of text.split('\n').filter((l) => /from '\.\/state'/.test(l))) expect(line).toMatch(/^import type /)
    }
  })
})
