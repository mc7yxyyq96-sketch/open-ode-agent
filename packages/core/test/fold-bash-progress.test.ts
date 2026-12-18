import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BackgroundJobs, bashTool, createSession, ScriptedMockModel, type AgentEvent, type ToolContext } from '../src'

let cwd: string
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-fold-bash-'))
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

const run = async (command: string, options: Partial<ToolContext> = {}) => {
  const lines: string[] = []
  const result = await bashTool.execute({ command }, { cwd, readFiles: new Set(), progress: text => lines.push(text), ...options })
  return { lines, result }
}

describe('Fold foreground terminal preview', () => {
  it('sends real progress before the final result with the correct tool identity', async () => {
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Bash', input: { command: 'echo first && echo second' } }] },
      { text: 'ok' },
    ])
    const session = createSession({ cwd, model, skillDirs: [], mode: 'auto' })
    const events: AgentEvent[] = []
    for await (const event of session.send('print two lines')) events.push(event)
    await session.jobs.dispose()
    const progress = events.filter(e => e.type === 'tool.progress')
    const result = events.find(e => e.type === 'tool.result')
    expect(progress.map(e => e.text).join('')).toBe('first\nsecond\n')
    expect(progress[0]).toMatchObject({ name: 'Bash', toolCallId: result?.toolCallId })
    expect(events.indexOf(progress[0]!)).toBeLessThan(events.indexOf(result!))
    expect(result?.output).toBe('first\nsecond')
  })

  it('never runs or previews a denied command', async () => {
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Bash', input: { command: 'echo denied' } }] },
      { text: 'stopped' },
    ])
    const session = createSession({ cwd, model, skillDirs: [], mode: 'default' })
    const events: AgentEvent[] = []
    for await (const event of session.send('print a line')) {
      if (event.type === 'permission.request') session.respond(event.requestId, 'deny')
      events.push(event)
    }
    await session.jobs.dispose()
    expect(events.some(e => e.type === 'permission.request')).toBe(true)
    expect(events.some(e => e.type === 'tool.progress')).toBe(false)
    expect(events.find(e => e.type === 'tool.result')?.isError).toBe(true)
  })

  it('reassembles UTF-8 and split ANSI sequences separately from stderr, and leaves the unterminated tail to the result', async () => {
    const script = [
      'const b=Buffer.from("进度🌱")',
      'process.stdout.write(b.subarray(0,4))',
      'setTimeout(()=>process.stderr.write("notice\\n"),25)',
      'setTimeout(()=>process.stdout.write(Buffer.concat([b.subarray(4),Buffer.from("\\x1b[3")])),50)',
      'setTimeout(()=>process.stdout.write("2m ok\\x1b[0m\\ntail"),75)',
    ]
    const { lines, result } = await run("node -e '" + script.join(';') + "'")
    expect(lines).toContain('notice\n')
    expect(lines).toContain('进度🌱 ok\n')
    expect(lines).toHaveLength(2)
    expect(result.output).toMatch(/tail$/)
  })

  it('redacts split secrets, flags and exact synthetic command secrets before streaming and preserves the original result', async () => {
    const { lines, result } = await run(
      'node -e \'process.stdout.write("DEPLOY_TOKEN=hidden-");setTimeout(()=>console.log("example\\n--password sample-password\\nopaque-example"),25)\'',
      { commandEnv: () => ({ TEST_SECRET: 'opaque-example' }) },
    )
    expect(lines).toEqual(['DEPLOY_TOKEN=[REDACTED]\n', '--password [REDACTED]\n', '[REDACTED]\n'])
    expect(result.output).toContain('DEPLOY_TOKEN=hidden-example')
  })

  it.each([
    'console.log("-----BEGIN PRIVATE KEY-----\\nprivate-material\\n-----END PRIVATE KEY-----")',
    'console.log("token="+"t".repeat(5000))',
    'console.log("progress\\n".repeat(400))',
    'console.log(("z".repeat(3000)+"\\n").repeat(8))',
  ])('stops instead of forwarding key material or slicing a line at the cap (%s)', async (script) => {
    const { lines, result } = await run("node -e '" + script + ';console.log("tail")\'')
    expect(lines.at(-1)).toBe('[Live preview limited]\n')
    expect(lines.join('')).not.toMatch(/private-material|BEGIN PRIVATE|tttt|tail/)
    expect(lines.join('').length).toBeLessThan(16_000)
    expect(lines.length).toBeLessThanOrEqual(201)
    expect(result.output.endsWith('tail')).toBe(true)
  })

  it('keeps the original exit code for a failed command', async () => {
    const { result, lines } = await run('echo warning >&2; exit 3')
    expect(lines).toEqual(['warning\n'])
    expect(result).toEqual({ isError: true, output: 'warning\n[exit code 3]' })
  })

  it('detaches the preview when a foreground command moves into the background', async () => {
    const jobs = new BackgroundJobs()
    try {
      const { lines } = await run('echo ready; node -e \'setTimeout(()=>console.log("late"),500)\'', { jobs, autoBackground: { ms: 200, wakes: false } })
      expect(jobs.list()[0]?.adopted).toBe(true)
      await jobs.wait(jobs.list()[0]!.id)
      expect(jobs.list()[0]?.tail).toContain('late')
      expect(lines).toEqual(['ready\n'])
    } finally {
      await jobs.dispose()
    }
  })
})
