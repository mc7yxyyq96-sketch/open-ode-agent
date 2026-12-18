import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import { describeJob, type JobInfo } from './background'
import { folderProblem } from './fs-errors'
import { truncateWithSpill } from './output-spill'
import { defineTool, truncate, type ToolContext } from './types'
import { bashShellSentence, commandSpawnOptions, currentShell, killCommandTree, type ShellInfo } from '../sandbox/shell'
import { autoBackgroundAt, autoBackgroundText } from '../engine/auto-background'
import { looksSandboxBlocked, NO_SANDBOX, sandboxedCommand, sandboxHint, type SandboxPolicy } from '../sandbox'
import { secretEnvValues } from '../secrets/redact'
import { redactDisplay } from '../secrets/redact-display'
import { redactOutput } from '../secrets/redact-kinds'

export const DEFAULT_BASH_TIMEOUT = 120_000
const MAX_BASH_TIMEOUT = 600_000

// The runner forwards progress before the final result is redacted. Emit only complete
// lines, independently per pipe, so a split credential never appears in a partial update.
// Leave unterminated lines to the result, including when a job takes over the streams.
function bashProgress(emit: (text: string) => void, env: NodeJS.ProcessEnv) {
  const pending = { stdout: '', stderr: '' }
  const extra = secretEnvValues(env).flatMap(value => value.split(/\r?\n/))
  let remaining = 12_000
  let lines = 200
  const stop = () => {
    remaining = 0
    pending.stdout = pending.stderr = ''
    emit('[Live preview limited]\n')
  }
  return (pipe: keyof typeof pending, text: string) => {
    if (!remaining) return
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      // Don't slice inside a secret or restart after losing the context of a private key.
      if (pending[pipe].length + (end < 0 ? text.length : end) - start > 4096 || !lines) return stop()
      if (end < 0) {
        pending[pipe] += text.slice(start)
        return
      }
      const raw = (pending[pipe] + text.slice(start, end)).replace(/\r$/, '')
      pending[pipe] = ''
      start = end + 1
      if (raw.includes('\r')) return stop()
      const clear = stripAnsi(raw)
      if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffd]|\p{Bidi_Control}|-----BEGIN [A-Z0-9 ]*(?:PRIVATE|SECRET) KEY/iu.test(clear)) return stop()
      const safe = redactDisplay(redactOutput(clear, { extra }), { kind: 'command', extra }).text + '\n'
      if (safe.length >= remaining) return stop()
      lines--
      remaining -= safe.length
      emit(safe)
    }
  }
}

/** the Bash tool's description for this machine's shell */
export function bashToolDescription(shell: ShellInfo = currentShell(), platform: NodeJS.Platform = process.platform): string {
  const bg = platform === 'win32' && shell.kind === 'powershell' ? 'Do not use Start-Process or Start-Job for that.' : 'Do not use `&` or nohup for that.'
  return (
    `${bashShellSentence(shell, platform)} Default timeout ${DEFAULT_BASH_TIMEOUT / 1000}s; output over ~30KB is truncated. ` +
    'For long-running commands (servers, watchers, builds) use run_in_background: true ' +
    `(job id at once; BashOutput reads, KillBash stops). ${bg} ` +
    // the agent shell keeps a folder and variables between calls (only via state-only commands)
    'Commands of only `cd`/`export`/`unset` (&& or ;) set the folder (inside the project) and env of later calls.'
  )
}

export const bashTool = defineTool({
  name: 'Bash',
  kind: 'exec',
  progress: true,
  // names the shell commands really run in (Windows: Git Bash or PowerShell); read when the tools are sent
  get description() {
    return bashToolDescription()
  },
  inputSchema: z.object({
    command: z.string().describe('The command to run'),
    timeout: z.number().int().positive().optional().describe('Timeout in ms (max 600000)'),
    description: z.string().optional().describe('What the command does, briefly'),
    run_in_background: z.boolean().optional().describe('Job id at once (BashOutput / KillBash)'),
    outside_sandbox: z
      .string()
      .optional()
      .describe('Only after the sandbox blocked this command: one-line reason to run it unsandboxed (user is asked)'),
  }),
  subject: (i, ctx) => ({
    tool: 'Bash',
    kind: 'exec',
    command: i.command,
    ...(ctx.shell ? { cwd: ctx.shell.cwd() } : {}),
    ...(typeof i.outside_sandbox === 'string' && sandboxOn(ctx) ? { outsideSandbox: i.outside_sandbox } : {}),
  }),
  preview: (i, ctx) => `${i.run_in_background ? '(background) ' : ''}${typeof i.outside_sandbox === 'string' && sandboxOn(ctx) ? '(outside the sandbox) ' : ''}$ ${i.command}`,
  async execute(i, ctx) {
    // `cd` / `export` / `unset` only: the agent shell's state changes (nothing runs)
    const state = !i.run_in_background ? ctx.shell?.run(i.command) : undefined
    if (state) return state
    const cwd = ctx.shell?.cwd() ?? ctx.cwd
    if (!fs.existsSync(cwd)) return { output: `Folder not found: ${cwd}`, isError: true }
    const badCwd = await folderProblem(cwd, cwd)
    if (badCwd) return { output: badCwd, isError: true }
    // the permission engine already asked the user before an outside_sandbox call gets here
    const policy: SandboxPolicy = ctx.sandbox && typeof i.outside_sandbox !== 'string' ? ctx.sandbox.policy : NO_SANDBOX
    let argv: { file: string; args: string[] }
    try {
      argv = sandboxedCommand(i.command, policy, { cwd: ctx.cwd, chdir: cwd, support: ctx.sandbox?.support })
    } catch (e: any) {
      return { output: e?.message ?? String(e), isError: true }
    }
    const hint = (out: string, failed: boolean) => (failed && looksSandboxBlocked(out, policy) ? `${out}\n${sandboxHint(policy)}` : out)
    if (i.run_in_background) {
      if (!ctx.jobs) return { output: 'Background jobs are not available in this session; run the command without run_in_background.', isError: true }
      let job: JobInfo
      try {
        job = ctx.jobs.start(i.command, cwd, { description: i.description, env: bashEnv(ctx), argv, ...(policy.mode !== 'full' ? { sandbox: policy.mode } : {}) })
      } catch (e: any) {
        return { output: e?.message ?? String(e), isError: true }
      }
      // a short look so typos and instant failures surface now instead of on the next BashOutput
      const early = await ctx.jobs.wait(job.id, BACKGROUND_PEEK_MS)
      const r = ctx.jobs.read(job.id)
      const failed = r.job.status !== 'running' && r.job.exitCode !== 0
      return { output: hint(backgroundStartText(early ?? job, r.output), failed), isError: failed }
    }
    const timeout = Math.min(i.timeout ?? DEFAULT_BASH_TIMEOUT, MAX_BASH_TIMEOUT)
    // past this point a still-running command becomes a background job instead of being killed
    const handAt = ctx.jobs ? autoBackgroundAt(ctx.autoBackground, i.timeout, timeout) : undefined
    if (ctx.signal?.aborted) return { output: 'Interrupted by the user.', isError: true }
    return new Promise<{ output: string; isError: boolean }>((resolve) => {
      const startedAt = new Date().toISOString()
      const env = bashEnv(ctx)
      const report = ctx.progress && bashProgress(ctx.progress, env)
      const child = spawn(argv.file, argv.args, {
        cwd,
        env,
        ...commandSpawnOptions(),
      })
      let out = ''
      let timedOut = false
      const outDec = new StringDecoder('utf8')
      const errDec = new StringDecoder('utf8')
      const onOut = (d: Buffer) => {
        const s = outDec.write(d)
        if (out.length < 2_000_000) out += s
        report?.('stdout', s)
      }
      const onErr = (d: Buffer) => {
        const s = errDec.write(d)
        if (out.length < 2_000_000) out += s
        report?.('stderr', s)
      }
      child.stdout.on('data', onOut)
      child.stderr.on('data', onErr)
      const kill = () => {
        killCommandTree(child)
      }
      // created first, so at the same delay the hand-over runs before the timeout kill
      const handTimer = handAt !== undefined ? setTimeout(() => handOver(), handAt) : undefined
      const timer = setTimeout(() => { timedOut = true; kill() }, timeout)
      ctx.signal?.addEventListener('abort', kill, { once: true })
      const onError = (e: Error) => {
        clearTimeout(timer)
        clearTimeout(handTimer)
        ctx.signal?.removeEventListener('abort', kill)
        resolve({ output: `Failed to start: ${e.message}`, isError: true })
      }
      const onClose = (code: number | null) => {
        clearTimeout(timer)
        clearTimeout(handTimer)
        ctx.signal?.removeEventListener('abort', kill)
        if (out.length < 2_000_000) out += outDec.end() + errDec.end()
        const clear = stripAnsi(out).trimEnd()
        let output = ctx.spillOutput === false ? truncate(clear) : truncateWithSpill(clear)
        if (timedOut) output += `\n[command timed out after ${timeout / 1000}s]`
        else if (code !== 0) output += `\n[exit code ${code}]`
        ctx.onForegroundExit?.(timedOut || ctx.signal?.aborted ? null : code)
        resolve({ output: hint(output || '(no output)', !timedOut && code !== 0), isError: timedOut || code !== 0 })
      }
      child.on('error', onError)
      child.on('close', onClose)
      // the same process carries on as a job (no restart); a stop before this point still kills the whole tree
      const handOver = () => {
        const jobs = ctx.jobs
        if (!jobs || !ctx.autoBackground || ctx.signal?.aborted || child.exitCode !== null || child.signalCode !== null || !jobs.hasRoom) return // stays in the foreground until its timeout
        clearTimeout(timer)
        child.stdout.off('data', onOut)
        child.stderr.off('data', onErr)
        child.off('error', onError)
        child.off('close', onClose)
        ctx.signal?.removeEventListener('abort', kill)
        const so = stripAnsi(out + outDec.end() + errDec.end())
        const job = jobs.adopt(child, i.command, cwd, { description: i.description, output: so, startedAt, ...(policy.mode !== 'full' ? { sandbox: policy.mode } : {}) })
        resolve({ output: autoBackgroundText(job, handAt!, truncate(so.trimEnd(), 4000), ctx.autoBackground.wakes), isError: false })
      }
    })
  },
})

/** the environment of an agent command: the host's extras, then the agent shell's variables */
const bashEnv = (ctx: ToolContext) => {
  const env = childEnv(ctx.commandEnv?.(), ctx.commandBaseEnv)
  return ctx.shell?.applyEnv(env) ?? env
}

const sandboxOn = (ctx: ToolContext) => !!ctx.sandbox && ctx.sandbox.policy.mode !== 'full'

/** how long `run_in_background` waits for early output before returning */
export const BACKGROUND_PEEK_MS = 400

function backgroundStartText(j: JobInfo, output: string): string {
  const out = truncate(output.trimEnd(), 4000)
  if (j.status !== 'running')
    return `Background job ${j.id} ${describeJob(j)}.${out ? `\nOutput:\n${out}` : ' No output.'}`
  return (
    `Started background job ${j.id} (pid ${j.pid}). It keeps running while you continue.\n` +
    (out ? `Output so far:\n${out}\n` : '') +
    `Read new output with BashOutput {"bash_id":"${j.id}"}; stop it with KillBash {"bash_id":"${j.id}"}.`
  )
}

export function childEnv(extra?: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...extra, PAGER: 'cat', GIT_PAGER: 'cat', NO_COLOR: '1', TERM: 'dumb' }
  delete env.FORCE_COLOR
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8'
  return env
}

export function stripAnsi(s: string) {
  return s
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line
      const parts = line.split('\r')
      for (let k = parts.length - 1; k >= 0; k--) if (parts[k]!.length > 0) return parts[k]!
      return ''
    })
    .join('\n')
}
