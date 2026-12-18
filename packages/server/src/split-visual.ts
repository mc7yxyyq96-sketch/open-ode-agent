import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  appendPermissionAudit, auditLogPath, auditSubject, bashTool, failureVisual, inspectVisualProject, liveMatchesCommit,
  loadSettings, loadVisualProject, liveStackCommands, PermissionEngine, redactAs, runGit, visualStackAllowed, WORKTREE_DIR,
  type SandboxPolicy, type Session, type SessionStore, type SplitVerificationContext, type VisionReviewer, type VisualReport, type VisualSpec,
} from '@ode/core'
import { liveReadAccess } from './live-preview-routes'
import type { LiveSession } from './live-session'
import { presetSessionOpts } from './preset-routes'

const sha256 = /^[a-f0-9]{64}$/

/** A verdict must cover the entire specified path in both expected viewports.
 * Neither task reports nor a receipt submitted by a client are authoritative. */
export function visualPassed(spec: VisualSpec, report: VisualReport | undefined) {
  if (spec.vision) {
    const review = report?.review
    if (!review || review.verdict !== 'pass' || !review.model.trim() || !review.summary.trim() || review.issues.length ||
      review.hashes.length !== 2 || !review.hashes.every((hash, i) => hash === report.screens[i]?.hash)) return false
  }
  return !!report?.passed && report.entry === spec.entry && sha256.test(report.digest) &&
    report.screens.length === 2 && [[1024, 720], [390, 780]].every(([width, height]) =>
      report.screens.some(screen => screen.width === width && screen.height === height &&
        screen.steps === (spec.clicks?.length ?? 0) && screen.issues.length === 0 && sha256.test(screen.hash)))
}

type Inspection = { sandbox: SandboxPolicy; reviewer?: VisionReviewer; canReview?(): boolean }

// The test approval explicitly names both launchers and the screenshot
// recipient. Hooks apply separately, using the original session, never the
// temporary worktree's settings. No frames go to hooks or the audit log.
function inspectionHooks(spec: VisualSpec, session: Session, home: string, o: Inspection, signal?: AbortSignal) {
  const calls = [
    ...(spec.stack ? liveStackCommands(spec.stack).map(command => ({
      tool_name: 'Bash', tool_input: { command }, tool_use_id: randomUUID(),
    })) : []),
    ...(spec.vision || spec.stack ? [{
      tool_name: 'VisualCheck', tool_input: { entry: spec.entry, model: o.reviewer?.id }, tool_use_id: randomUUID(),
    }] : []),
  ]
  return async (phase: 'PreToolUse' | 'PostToolUse', passed?: boolean) => {
    for (const call of calls) {
      signal?.throwIfAborted()
      const result = session.hooks.has(phase) && await session.hooks.run(phase,
        passed === undefined ? call : { ...call, tool_response: { passed } },
        { subject: call.tool_name, toolCallId: call.tool_use_id, signal, permissionMode: session.permissions.mode })
      const blocked = result && (result.blocked || result.stop || result.runs.some(r => r.outcome !== 'ok'))
      if (phase === 'PreToolUse' || blocked) {
        appendPermissionAudit({ file: auditLogPath(home) }, {
          at: new Date().toISOString(), sessionId: session.id, mode: session.permissions.mode,
          agent: 'test', toolCallId: call.tool_use_id, tool: call.tool_name, kind: call.tool_name === 'Bash' ? 'exec' : 'read',
          subject: auditSubject({}, call.tool_input), asked: true, answer: 'once',
          ...(blocked ? { by: 'hook', outcome: 'denied', reason: 'Candidate inspection blocked by ' + phase }
            : { by: 'user', outcome: 'allowed', reason: 'Approved this candidate inspection' }),
        })
      }
      if (blocked) return false
    }
    return true
  }
}

/** The command ran on a separate disposable checkout. Read only committed
 * resources in the original candidate, under both their real and parent paths. */
export async function inspectSplitVisual(
  ctx: SplitVerificationContext, spec: VisualSpec, parent: LiveSession, store: SessionStore, home: string,
  o: Inspection,
): Promise<VisualReport> {
  const { worktree: wt, signal, candidate } = ctx
  const session = parent.session
  if (!session) return failureVisual(spec)
  const hooks = inspectionHooks(spec, session, home, o, signal)
  const original = parent.cwd
  try {
    signal?.throwIfAborted()
    const root = path.join(await realpath(wt.root), WORKTREE_DIR, wt.id)
    const prefix = (await runGit(original, ['--no-replace-objects', 'rev-parse', '--show-prefix'])).replace(/\r?\n$/, '')
    const cwd = path.resolve(root, prefix)
    if (root !== await realpath(wt.path) || (cwd !== root && !cwd.startsWith(root + path.sep)) || cwd !== await realpath(cwd))
      return failureVisual(spec)
    const realOriginal = await realpath(original)
    const policy = () => liveReadAccess(parent, store, home, 'VisualCheck')
    let access = policy()
    function permitted(absolute: string) {
      const rel = path.relative(cwd, absolute)
      const inside = absolute.startsWith(cwd + path.sep) || (!!spec.stack?.framework && absolute === cwd)
      return !signal?.aborted && parent.cwd === original && parent.mode !== 'plan' && inside &&
        access(absolute) && access(path.join(original, rel)) && (original === realOriginal || access(path.join(realOriginal, rel)))
    }
    const project = await loadVisualProject(cwd, spec, permitted)
    if (spec.stack?.framework) project.frameworkRoot = realOriginal
    const current = () => {
      if (parent.session !== session || session.permissions.mode === 'plan' || parent.busy ||
          (spec.vision && o.reviewer && !o.canReview?.())) return Promise.resolve(false)
      if (spec.stack) {
        parent.rulesFollower?.check()
        const fresh = new PermissionEngine({ cwd: original, mode: parent.mode, rules: loadSettings(original, home).permissions })
        const options = presetSessionOpts(parent, store)
        if (session.tools.get('Bash') !== bashTool || !visualStackAllowed(session.permissions, spec.stack, options) ||
            !visualStackAllowed(fresh, spec.stack, options) || JSON.stringify(session.sandbox().policy) !== JSON.stringify(o.sandbox))
          return Promise.resolve(false)
      }
      access = policy()
      return project.current()
    }
    if (!await liveMatchesCommit(cwd, project, candidate) || !await current() || !await hooks('PreToolUse')) return failureVisual(spec)
    const report = await inspectVisualProject(wt.root, { ...project, current }, spec, signal, o.reviewer, o.sandbox)
    if (!await hooks('PostToolUse', report.passed) || !await current() || !await liveMatchesCommit(cwd, project, candidate) ||
        report.digest !== project.digest || (report.passed && !visualPassed(spec, report)))
      return failureVisual(spec)
    return { ...report, attempts: ctx.attempt }
  } catch {
    signal?.throwIfAborted()
    return failureVisual(spec)
  }
}

export function inspectionVerdict(spec: VisualSpec, report: VisualReport) {
  const passed = visualPassed(spec, report)
  const issues = report.screens.flatMap(s => s.issues.map(i =>
    [s.width + '×' + s.height, i.code, i.selector, i.detail].filter(Boolean).join(' ')))
  const repairable = issues.length > 0 && (!spec.vision || !!report.review && report.review.verdict !== 'unavailable') &&
    !report.screens.some(s => s.issues.some(i => i.code === 'unavailable'))
  const summary = passed ? 'desktop and mobile passed' : repairable ? 'failed' : 'unavailable'
  const review = report.review?.verdict === 'revise' ? ['Reviewer summary: ' + report.review.summary] : []
  const output = ['Visual verification ' + summary + ' (' + spec.entry + ')', ...review, ...issues].join('\n')
  return { passed, repairable, output: redactAs(redactAs(output, 'command'), 'output').slice(0, 3500) }
}
