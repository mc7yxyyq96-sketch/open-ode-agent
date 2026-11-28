import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hookKey, hookStats, listHooks, loadSettings, readHookLog, setWorkspaceHooksDisabled } from '../src'

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))
const write = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v))
}

describe('hook inventory', () => {
  it('lists hooks per settings file with scope, matcher and timeout', () => {
    const home = tmp('hinv-home-')
    const cwd = tmp('hinv-proj-')
    write(path.join(home, '.ode/settings.json'), { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi', timeout: 5 }] }] } })
    write(path.join(cwd, '.ode/settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'sh guard.sh' }, { type: 'prompt', command: 'x' }] }] } })
    write(path.join(cwd, '.ode/settings.local.json'), '{ not json')
    const inv = listHooks(cwd, home)
    expect(inv.hooks).toEqual([
      { event: 'SessionStart', command: 'echo hi', timeoutS: 5, file: path.join(home, '.ode/settings.json'), scope: 'user' },
      { event: 'PreToolUse', matcher: 'Bash', command: 'sh guard.sh', timeoutS: 60, file: path.join(cwd, '.ode/settings.json'), scope: 'project' },
    ])
    expect(inv.disabled).toBe(false)
    expect(inv.files).not.toContain(path.join(cwd, '.mcp.json'))
  })

  it('toggles disableAllHooks in settings.local.json, keeping other keys', () => {
    const home = tmp('hinv-home-')
    const cwd = tmp('hinv-proj-')
    const local = path.join(cwd, '.ode/settings.local.json')
    write(path.join(cwd, '.ode/settings.json'), { hooks: { Stop: [{ hooks: [{ command: 'sh stop.sh' }] }] } })
    write(local, { model: 'deepseek-pro', permissions: { allow: ['Bash(ls)'] } })
    expect(setWorkspaceHooksDisabled(cwd, true)).toBe(local)
    let inv = listHooks(cwd, home)
    expect(inv).toMatchObject({ disabled: true, disabledBy: [local] })
    expect(inv.hooks).toHaveLength(1) // still listed, shown as off
    expect(loadSettings(cwd, home).hooks).toEqual({}) // and really off for sessions
    setWorkspaceHooksDisabled(cwd, false)
    expect(JSON.parse(fs.readFileSync(local, 'utf8'))).toEqual({ model: 'deepseek-pro', permissions: { allow: ['Bash(ls)'] } })
    expect(listHooks(cwd, home).disabled).toBe(false)
    write(local, '[1]')
    expect(() => setWorkspaceHooksDisabled(cwd, true)).toThrow(/not a JSON object/)
  })

  it('reads recent runs newest first, filtered by workspace, with stats per hook', () => {
    const dir = tmp('hinv-log-')
    const f = path.join(dir, 'hooks.jsonl')
    const line = (o: object) => JSON.stringify({ at: '2026-10-29T12:00:00.000Z', sessionId: 's1', cwd: '/a', event: 'PreToolUse', command: 'sh guard.sh', outcome: 'ok', exitCode: 0, durationMs: 4, stdout: '', stderr: '', ...o })
    fs.writeFileSync(
      f,
      [
        line({ at: '2026-10-29T12:00:01.000Z' }),
        line({ at: '2026-10-29T12:00:02.000Z', outcome: 'error', exitCode: 1, stderr: 'boom\n', message: 'boom' }),
        '{"torn',
        line({ at: '2026-10-29T12:00:03.000Z', cwd: '/b' }),
        line({ at: '2026-10-29T12:00:04.000Z', event: 'Stop', command: 'sh stop.sh', outcome: 'blocked', exitCode: 2 }),
      ].join('\n') + '\n',
    )
    const runs = readHookLog(f, { cwd: '/a' })
    expect(runs.map((r) => r.at.slice(17, 19))).toEqual(['04', '02', '01'])
    expect(runs[1]).toMatchObject({ outcome: 'error', stderr: 'boom', message: 'boom' })
    expect(runs[0]).not.toHaveProperty('stdout')
    expect(readHookLog(f, { limit: 2 })).toHaveLength(2)
    expect(readHookLog(path.join(dir, 'missing.jsonl'))).toEqual([])
    const st = hookStats(runs)[hookKey({ event: 'PreToolUse', command: 'sh guard.sh' })]
    expect(st).toMatchObject({ runs: 2, failures: 1, last: { outcome: 'error' } })
  })
})
