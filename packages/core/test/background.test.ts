import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BackgroundJobs, bashOutputTool, bashTool, createSession, describeJob, killBashTool, ScriptedMockModel, type AgentEvent, type ToolContext } from '../src'

let dir: string
let jobs: BackgroundJobs
let ctx: ToolContext
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bg-'))
  jobs = new BackgroundJobs({ killGraceMs: 300 })
  ctx = { cwd: dir, readFiles: new Set(), jobs }
})
afterEach(async () => {
  await jobs.dispose()
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (f: () => boolean, ms = 5000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })

describe('BackgroundJobs', () => {
  it('reads output incrementally, filters lines and reports the exit', async () => {
    const j = jobs.start('printf "one\\nERROR two\\n"; sleep 0.2; printf "three\\nERROR four\\n"; exit 3', dir)
    expect(j).toMatchObject({ id: 'bg-1', status: 'running', cwd: dir })
    await until(() => jobs.get('bg-1')!.outputChars > 0)
    await until(() => jobs.get('bg-1')!.tail.includes('two'))
    expect(jobs.read('bg-1').output).toBe('one\nERROR two\n')
    const done = await jobs.wait('bg-1')
    expect(done).toMatchObject({ status: 'exited', exitCode: 3 })
    expect(jobs.read('bg-1', { filter: /ERROR/ }).output).toBe('ERROR four')
    expect(jobs.read('bg-1').output).toBe('') // the filtered read consumed the rest
    expect(jobs.read('bg-1', { since: 0 }).output).toContain('three') // clients read without moving the cursor
    expect(describeJob(done!)).toMatch(/^exited 3 after \d+s$/)
  })

  it('keeps a ring buffer and says how much a reader missed', async () => {
    const small = new BackgroundJobs({ maxBufferChars: 100, tailChars: 30 })
    small.start('for i in $(seq 1 50); do echo "line-$i"; done', dir)
    const j = await small.wait('bg-1')
    expect(j!.outputChars).toBeGreaterThan(300)
    expect(j!.droppedChars).toBe(j!.outputChars - 100)
    expect(j!.tail.length).toBeLessThanOrEqual(30)
    expect(j!.tail.endsWith('line-50\n')).toBe(true)
    const r = small.read('bg-1')
    expect(r.missed).toBe(j!.droppedChars)
    expect(r.output.length).toBe(100)
    await small.dispose()
  })

  it('kill() stops the whole process group, and the job limit applies', async () => {
    const limited = new BackgroundJobs({ maxRunning: 1, killGraceMs: 300 })
    const j = limited.start('sleep 30 & echo child=$!; wait', dir)
    expect(() => limited.start('sleep 1', dir)).toThrow(/already running/)
    await until(() => /child=\d+/.test(limited.get(j.id)!.tail))
    const child = Number(/child=(\d+)/.exec(limited.get(j.id)!.tail)![1])
    expect(alive(child)).toBe(true)
    const killed = await limited.kill(j.id)
    expect(killed.status).toBe('killed')
    await until(() => !alive(child))
    expect(limited.start('true', dir).id).toBe('bg-2')
    await limited.dispose()
  })

  it('strips ANSI colours, also when an escape is split across chunks', async () => {
    jobs.start(`printf '\\033[3'; sleep 0.1; printf '1mred\\033[0m done\\n'`, dir)
    await jobs.wait('bg-1')
    expect(jobs.read('bg-1').output).toBe('red done\n')
  })
})

describe('Bash run_in_background + BashOutput + KillBash', () => {
  it('returns at once with a job id, then reads and kills it', async () => {
    const t = Date.now()
    const r = await bashTool.execute({ command: 'echo ready; sleep 20', run_in_background: true }, ctx)
    expect(Date.now() - t).toBeLessThan(3000)
    expect(r.isError).toBe(false)
    expect(r.output).toMatch(/^Started background job bg-1 \(pid \d+\)/)
    expect(r.output).toContain('Output so far:\nready')
    const o = await bashOutputTool.execute({ bash_id: 'bg-1' }, ctx)
    expect(o.output).toMatch(/^bg-1 running for \d+s: echo ready; sleep 20\n\(no new output\)$/)
    const list = await bashOutputTool.execute({}, ctx)
    expect(list.output).toMatch(/- bg-1: running for/)
    const k = await killBashTool.execute({ bash_id: 'bg-1' }, ctx)
    expect(k.output).toMatch(/^Stopped bg-1 .*killed after/)
    expect((await killBashTool.execute({ bash_id: 'bg-1' }, ctx)).output).toMatch(/already killed/)
    expect((await bashOutputTool.execute({ bash_id: 'bg-9' }, ctx)).isError).toBe(true)
    expect((await bashOutputTool.execute({ bash_id: 'bg-1', filter: '(' }, ctx)).output).toMatch(/Invalid filter/)
  })

  it('an instant failure is reported in the start result', async () => {
    const r = await bashTool.execute({ command: 'no-such-cmd-xyz', run_in_background: true }, ctx)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/^Background job bg-1 exited 127/)
    expect(r.output).toMatch(/not found/)
  })

  it('needs a jobs manager', async () => {
    const r = await bashTool.execute({ command: 'sleep 1', run_in_background: true }, { cwd: dir, readFiles: new Set() })
    expect(r).toMatchObject({ isError: true })
  })
})

describe('agent loop with a background dev server', () => {
  it('the server keeps running while the agent continues, then the agent stops it', async () => {
    const port = await freePort()
    const server = `node -e "require('http').createServer((q,s)=>{console.log('GET '+q.url);s.end('hello from dev')}).listen(${port},()=>console.log('listening on ${port}'))"`
    const model = new ScriptedMockModel([
      { text: 'Starting the dev server.', toolCalls: [{ name: 'Bash', input: { command: server, run_in_background: true, description: 'dev server' } }] },
      { toolCalls: [{ name: 'Bash', input: { command: `sleep 0.5; curl -s http://127.0.0.1:${port}/health` } }] },
      { toolCalls: [{ name: 'BashOutput', input: { bash_id: 'bg-1' } }] },
      { toolCalls: [{ name: 'KillBash', input: { bash_id: 'bg-1' } }] },
      { text: 'The server answered; stopped it.' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', jobs })
    expect(s.jobs).toBe(jobs)
    const results: Array<{ name: string; output: string }> = []
    for await (const e of s.send('start the server and check it') as AsyncGenerator<AgentEvent>) if (e.type === 'tool.result') results.push(e)
    expect(results.map((r) => r.name)).toEqual(['Bash', 'Bash', 'BashOutput', 'KillBash'])
    expect(results[0].output).toMatch(/Started background job bg-1/)
    expect(results[1].output).toBe('hello from dev')
    expect(results[2].output).toContain('GET /health')
    expect(results[3].output).toMatch(/Stopped bg-1/)
    expect(jobs.get('bg-1')!.status).toBe('killed')
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
    // the system prompt teaches the pattern
    expect(s.system.text).toContain('run_in_background')
  })

  it('tells the model when a background job ended meanwhile', async () => {
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Bash', input: { command: 'sleep 0.6; echo built; exit 2', run_in_background: true } }] },
      { toolCalls: [{ name: 'Bash', input: { command: 'sleep 1' } }] },
      { toolCalls: [{ name: 'Bash', input: { command: 'true' } }] },
      { text: 'ok' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', jobs })
    for await (const _ of s.send('build in the background')) void _
    const toolTexts = (call: number) =>
      (model.calls[call].prompt as any[]).filter((m) => m.role === 'tool').map((m) => m.content.map((p: any) => p.output?.value ?? '').join(''))
    expect(toolTexts(2).at(-1)).toMatch(/\[background job bg-1 exited 2 after \d+s: sleep 0\.6; echo built; exit 2/)
    // only once
    expect(toolTexts(3).at(-1)).not.toMatch(/background job/)
  })

  it('plan mode blocks starting background commands', async () => {
    const model = new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'sleep 5', run_in_background: true } }] }, { text: 'ok' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan', jobs })
    for await (const _ of s.send('go')) void _
    expect(jobs.list()).toEqual([])
  })
})
