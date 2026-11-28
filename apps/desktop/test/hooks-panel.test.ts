import { describe, expect, it } from 'vitest'
import type { HooksResponse } from '@ode/server'
import { canEnable, groupHooks, outcomeLabel, runTone, shortFile, summarize } from '../src/renderer/src/lib/hooks-panel'

const base: HooksResponse = { cwd: '/p', configFiles: [], logFile: '/h/.ode/logs/hooks.jsonl', hooks: [], runs: [], disabled: false, disabledBy: [], localFile: '/p/.ode/settings.local.json' }
const hook = (event: any, command = 'x') => ({ event, command, timeoutS: 60, file: '/p/.ode/settings.json', scope: 'project' as const })
const run = (outcome: any, event: any = 'PreToolUse') => ({ at: '2026-10-29T12:00:00Z', event, command: 'x', outcome, exitCode: 0, durationMs: 1 })

describe('hooks panel logic', () => {
  it('groups hooks in lifecycle order', () => {
    expect(groupHooks([hook('Stop'), hook('PreToolUse', 'a'), hook('SessionStart'), hook('PreToolUse', 'b')]).map((g) => [g.event, g.hooks.length])).toEqual([
      ['SessionStart', 1],
      ['PreToolUse', 2],
      ['Stop', 1],
    ])
  })
  it('labels outcomes by event and tone', () => {
    expect(outcomeLabel(run('blocked', 'Stop'))).toBe('continued')
    expect(outcomeLabel(run('blocked', 'PostToolUse'))).toBe('feedback')
    expect(outcomeLabel(run('timeout'))).toBe('timed out')
    expect([run('ok'), run('blocked'), run('error')].map(runTone)).toEqual(['ok', 'warn', 'err'])
    expect(summarize({ ...base, hooks: [hook('Stop')], runs: [run('ok'), run('error'), run('timeout'), run('blocked')] })).toEqual({ hooks: 1, runs: 4, failed: 2, blocked: 1 })
  })
  it('shortens paths and only re-enables what the toggle owns', () => {
    expect(shortFile('/p/.ode/settings.json', '/p', '/h')).toBe('.ode/settings.json')
    expect(shortFile('/h/.ode/settings.json', '/p', '/h')).toBe('~/.ode/settings.json')
    expect(canEnable({ ...base, disabled: true, disabledBy: ['/p/.ode/settings.local.json'] })).toBe(true)
    expect(canEnable({ ...base, disabled: true, disabledBy: ['/h/.ode/settings.json'] })).toBe(false)
  })
})
