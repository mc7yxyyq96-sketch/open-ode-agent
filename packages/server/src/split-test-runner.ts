import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  appendPermissionAudit, auditLogPath, bashTool, looksSandboxBlocked, redactAs, sandboxHint, truncate, WORKTREE_DIR,
  type PermissionAuditEntry, type Session, type WorktreeInfo,
} from '@ode/core'
import type { LiveSession } from './live-session'

/** Keep the UI and the server on the same finite set. No command, flags or path supplied by an agent. */
export const splitTestCommands: readonly string[] = Object.freeze([
  'node --test', 'npm test', 'pnpm test', 'python -m pytest', 'cargo test', 'go test ./...',
])

interface TestRun {
  parent: LiveSession
  session: Session
  worktree: WorktreeInfo
  command: string
  signal: AbortSignal
  approve(command: string): Promise<boolean>
  assertClean?(): Promise<void>
  home: string
  /** Host only. Requests may not set this or exceed the normal Bash deadline. */
  timeoutMs?: number
}

function testEnv() {
  // Start afresh instead of inheriting credentials, NODE_OPTIONS, BASH_ENV, GIT_DIR or the live shell's state.
  const env: NodeJS.ProcessEnv = { CI: '1', PYTHONDONTWRITEBYTECODE: '1', GOWORK: 'off', GOFLAGS: '-count=1' }
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP',
    'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'APPDATA', 'LOCALAPPDATA', 'PNPM_HOME', 'RUSTUP_HOME', 'CARGO_HOME']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

const cleanText = (text: string) => truncate(redactAs(redactAs(text, 'output'), 'command'), 16000)
const refused = (output: string) => ({ exitCode: null, output: cleanText(output) })

/** An empty suite can return zero. A summary is a *second*, negative check only.
 * Output (including any line that resembles an exit code) cannot override the OS result. */
function hasResults(command: string, text: string) {
  const nodeCount = [...text.matchAll(/^(?:ℹ|#)[ \t]+pass[ \t]+(\d+)[ \t]*$/gm)].at(-1)
  const node = Number(nodeCount?.[1]) > 0
  switch (command) {
    case 'node --test': return node
    case 'python -m pytest': return /\b[1-9]\d* passed\b/.test(text)
    case 'cargo test': return /^test result: ok\. [1-9]\d* passed\b/m.test(text)
    case 'go test ./...': return /^ok[ \t]+.+[ \t]+\d+(?:\.\d+)?s[ \t]*$/m.test(text)
    // npm/pnpm can run several test frameworks. Require a recognizable test count.
    default: return node || /^\s*(?:Tests:?\s+.*?\b)?[1-9]\d*\s+pass(?:ed|ing)\b/im.test(text)
  }
}

function checkoutPath(wt: WorktreeInfo) {
  // A missing manifest must not cause a package manager to pick up a project in a parent folder.
  const expected = path.join(fs.realpathSync(wt.root), WORKTREE_DIR, wt.id)
  if (!/^[a-z0-9-]+$/.test(wt.id) || fs.realpathSync(wt.path) !== expected) throw new Error('The test checkout moved.')
  return expected
}

function manifestProblem(cwd: string, command: string) {
  const manifest = command === 'npm test' || command === 'pnpm test' ? 'package.json'
    : command === 'cargo test' ? 'Cargo.toml' : command === 'go test ./...' ? 'go.mod' : undefined
  if (!manifest) return
  const file = path.join(cwd, manifest)
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return 'Missing project manifest in the candidate checkout: ' + manifest
  if (manifest === 'package.json') {
    const script = JSON.parse(fs.readFileSync(file, 'utf8')).scripts?.test
    if (typeof script !== 'string' || !script.trim()) return 'No test script in the candidate package.json.'
  }
}

async function requestApproval(o: TestRun) {
  if (o.signal.aborted) return false
  let cancel!: () => void
  const stopped = new Promise<boolean>(resolve => { cancel = () => resolve(false) })
  o.signal.addEventListener('abort', cancel, { once: true })
  try { return await Promise.race([o.approve(o.command), stopped]) }
  finally { o.signal.removeEventListener('abort', cancel) }
}

/** Verify the integrated checkout in a foreground process. No model, persisted "always" answer,
 * background handoff, retry outside the sandbox or project-supplied replacement for Bash. */
export async function runSplitTests(o: TestRun): Promise<{ exitCode: number | null; output: string }> {
  const { parent, session, command, signal, worktree: wt } = o
  if (!splitTestCommands.includes(command)) return refused('Unsupported test command.')
  const toolCallId = 'split-check-' + randomUUID()
  function audit(outcome: PermissionAuditEntry['outcome'], by: PermissionAuditEntry['by'], reason: string, answer?: 'once' | 'deny') {
    appendPermissionAudit({ file: auditLogPath(o.home) }, {
      at: new Date().toISOString(), sessionId: parent.id, mode: session.permissions.mode,
      agent: 'test', toolCallId, tool: 'Bash', kind: 'exec', subject: command, by, outcome, reason,
      ...(answer ? { asked: true, answer } : {}),
    })
  }
  function checkPolicy() {
    signal.throwIfAborted()
    parent.rulesFollower?.check()
    if (parent.id !== session.id || parent.session !== session) throw new Error('The parent session changed.')
    if (session.permissions.mode === 'plan' || parent.mode === 'plan') throw new Error('Plan mode cannot run tests.')
    if (session.tools.get('Bash') !== bashTool) throw new Error('The built-in Bash tool is not available for this session.')
    const subject = { tool: 'Bash', kind: 'exec' as const, command, cwd: wt.path }
    const denied = session.permissions.denyReason(subject)
    const decision = session.permissions.evaluate(subject)
    if (denied || decision.decision === 'deny') throw new Error(denied || decision.reason)
  }
  try {
    checkPolicy()
    const cwd = checkoutPath(wt)
    // Hooks are host-side permission checks. Never execute an agent-modified copy of a
    // relative hook script in the untrusted candidate before the sandbox starts.
    const hooks = session.hooks
    const sandbox = session.sandbox()
    const input = {
      command, description: 'Split acceptance test',
      timeout: Math.max(1, Math.min(120_000, o.timeoutMs ?? 120_000)),
    }
    const tool = { tool_name: 'Bash', tool_input: input, tool_use_id: toolCallId }
    const hookOpts = { subject: 'Bash', toolCallId, signal, permissionMode: session.permissions.mode }
    if (await requestApproval(o) !== true) {
      audit(signal.aborted ? 'interrupted' : 'denied', 'user', 'Split verification not approved', signal.aborted ? undefined : 'deny')
      return refused(signal.aborted ? 'Verification stopped.' : 'Test command not approved.')
    }
    checkPolicy()
    checkoutPath(wt)
    if (hooks.has('PreToolUse')) {
      const pre = await hooks.run('PreToolUse', tool, hookOpts)
      if (pre.blocked || pre.stop || pre.runs.some(r => r.outcome !== 'ok')) {
        const reason = 'PreToolUse hook blocked the test. ' + (pre.reason || pre.stop || pre.runs.find(r => r.outcome !== 'ok')?.message || '')
        audit('denied', 'hook', reason)
        return refused(reason)
      }
    }
    await o.assertClean?.()
    checkPolicy()
    checkoutPath(wt)
    if (JSON.stringify(session.sandbox().policy) !== JSON.stringify(sandbox.policy)) throw new Error('Sandbox policy changed. Verify the candidate again.')
    const problem = manifestProblem(cwd, command)
    if (problem) return refused(problem)
    audit('allowed', 'user', 'Approved this verification attempt', 'once')
    let exitCode: number | null = null
    const result = await bashTool.execute(input, {
      cwd, readFiles: new Set(), signal, sandbox, commandBaseEnv: testEnv(), spillOutput: false,
      onForegroundExit: code => { exitCode = code },
    })
    if (signal.aborted) return refused('Verification stopped.')
    const output = cleanText(result.output.replace(sandboxHint(sandbox.policy), '').trimEnd())
    if (hooks.has('PostToolUse')) {
      const post = await hooks.run('PostToolUse', { ...tool, tool_response: { output, exitCode } }, hookOpts)
      if (post.blocked || post.stop) return refused('PostToolUse hook rejected the test. ' + (post.reason || post.stop))
    }
    if (signal.aborted) return refused('Verification stopped.')
    // A missing executable, blocked sandbox or empty pytest run is not a coding failure
    // for an agent to repair. Fail closed and require another explicit verification.
    if (exitCode === null || (exitCode === 0 && result.isError) || exitCode === 126 || exitCode === 127 ||
      (command === 'python -m pytest' && exitCode === 5) ||
      (exitCode !== 0 && looksSandboxBlocked(output, sandbox.policy))) return refused(output)
    if (exitCode === 0 && !hasResults(command, result.output))
      return refused('No passing tests could be confirmed. Check the test command and its summary.\n' + output)
    return { exitCode, output }
  } catch (e) {
    const message = signal.aborted ? 'Verification stopped.' : e instanceof Error ? e.message : String(e)
    audit(signal.aborted ? 'interrupted' : 'denied', 'system', message)
    return refused(message)
  }
}
