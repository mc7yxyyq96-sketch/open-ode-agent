import { describe, expect, it } from 'vitest'
import { duration, jobAge, jobStatus, jobsChip, jobTitle, lastLine, parseBackgroundResult, sortJobs, tailLines } from '../src/renderer/src/lib/jobs'

const iso = (n: number) => new Date(n).toISOString()
const job = (id: string, o: Record<string, unknown> = {}) => ({ id, command: `cmd ${id}`, status: 'running' as const, startedAt: iso(1000), ...o }) as any

describe('background jobs view logic', () => {
  it('formats durations', () => {
    expect(duration(0)).toBe('0s')
    expect(duration(4900)).toBe('4s')
    expect(duration(125_000)).toBe('2m 05s')
    expect(duration(3_780_000)).toBe('1h 03m')
    expect(jobAge(job('a'), 11_000)).toBe('10s')
    expect(jobAge(job('a', { status: 'exited', endedAt: iso(3000) }), 99_000)).toBe('2s')
  })
  it('labels status with a tone', () => {
    expect(jobStatus(job('a'))).toEqual({ label: 'Running', tone: 'run' })
    expect(jobStatus(job('a', { status: 'exited', exitCode: 0 })).tone).toBe('ok')
    expect(jobStatus(job('a', { status: 'exited', exitCode: 2 }))).toEqual({ label: 'Exited 2', tone: 'err' })
    expect(jobStatus(job('a', { status: 'exited', exitCode: null, signal: 'SIGSEGV' })).label).toBe('SIGSEGV')
    expect(jobStatus(job('a', { status: 'killed' })).label).toBe('Stopped')
    expect(jobStatus(job('a', { status: 'failed' })).tone).toBe('err')
  })
  it('chip counts running jobs, else finished ones; hidden with none', () => {
    expect(jobsChip([])).toBeNull()
    expect(jobsChip([job('a'), job('b'), job('c', { status: 'exited', exitCode: 1 })])).toEqual({ running: 2, label: '2 running', title: '3 background jobs · 2 running · 1 failed' })
    expect(jobsChip([job('a', { status: 'killed' })])!.label).toBe('1 finished')
  })
  it('sorts running first, then most recently ended', () => {
    const s = sortJobs([job('a', { status: 'exited', endedAt: iso(5000) }), job('b'), job('c', { status: 'killed', endedAt: iso(9000) }), job('d', { startedAt: iso(2000) })])
    expect(s.map((j) => j.id)).toEqual(['d', 'b', 'c', 'a'])
  })
  it('tails and titles', () => {
    expect(tailLines('\n  ready\nGET / 200\n\n', 5)).toEqual(['  ready', 'GET / 200'])
    expect(tailLines('a\nb\nc\nd', 2)).toEqual(['c', 'd'])
    expect(tailLines(undefined, 3)).toEqual([])
    expect(lastLine('x\n  last one  \n')).toBe('last one')
    expect(jobTitle(job('a', { description: 'Dev server' }))).toBe('Dev server')
    expect(jobTitle(job('a', { command: 'npm  run\n dev' }))).toBe('npm run dev')
  })
  it('parses background Bash results without the model-facing instructions', () => {
    const started = 'Started background job bg-3 (pid 4242). It keeps running while you continue.\nOutput so far:\nready on :5173\nGET /\nRead new output with BashOutput {"bash_id":"bg-3"}; stop it with KillBash {"bash_id":"bg-3"}.'
    expect(parseBackgroundResult(started)).toEqual({ id: 'bg-3', pid: 4242, ended: false, body: 'ready on :5173\nGET /' })
    const quiet = 'Started background job bg-1 (pid 7). It keeps running while you continue.\nRead new output with BashOutput {"bash_id":"bg-1"}; stop it with KillBash {"bash_id":"bg-1"}.'
    expect(parseBackgroundResult(quiet)).toEqual({ id: 'bg-1', pid: 7, ended: false, body: '' })
    expect(parseBackgroundResult('Background job bg-2 exited 127 after 0s.\nOutput:\nsh: nope: not found')).toEqual({ id: 'bg-2', pid: undefined, ended: true, body: 'sh: nope: not found' })
    expect(parseBackgroundResult('plain output')).toEqual({ ended: false, body: 'plain output' })
  })
})
