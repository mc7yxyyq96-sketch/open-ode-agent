import type { LiveProject, VisualSpec } from '../live-types'
import type { SandboxPolicy } from '../sandbox'
import { loadLiveProject } from './live-project'
import { startLiveStack } from './live-stack'
import { startFrameworkStack } from './framework-runtime'
import { auditVisual, validVisualSpec } from './visual-audit'
import type { VisionReviewer } from './vision-review'
import { WorkspaceReadError } from './work-read'

export function loadVisualProject(cwd: string, spec: VisualSpec, permitted: (file: string) => boolean,
  blob?: (file: string) => Promise<Buffer>) {
  if (!validVisualSpec(spec)) throw new WorkspaceReadError('Invalid preview specification.')
  return loadLiveProject(cwd, spec.entry, permitted, blob, spec.stack)
}

// Approval precedes this operation. Warm-up, browser use and disposal all
// share the same snapshot and abort signal. Never serve raw server scripts.
export async function launchVisualProject(snapshot: LiveProject, signal?: AbortSignal, sandbox?: SandboxPolicy) {
  const stack = snapshot.stack
  if (!stack || snapshot.readStack || !await snapshot.current()) throw new WorkspaceReadError('Invalid server snapshot.')
  signal?.throwIfAborted()
  const launch = stack.framework ? startFrameworkStack : startLiveStack
  const pair = await launch(snapshot, stack, signal, sandbox)
  try {
    signal?.throwIfAborted()
    if (!await snapshot.current()) throw new WorkspaceReadError('The project changed during startup.')
    const current = async () => pair.alive() && await snapshot.current() && pair.alive()
    return { project: { ...snapshot, readStack: pair.read, current }, close: pair.close }
  } catch (e) {
    await pair.close()
    throw e
  }
}

export async function inspectVisualProject(cwd: string, project: LiveProject, spec: VisualSpec,
  signal?: AbortSignal, reviewer?: VisionReviewer, sandbox?: SandboxPolicy) {
  if (!validVisualSpec(spec) || spec.entry !== project.entry || project.readStack ||
    spec.stack?.frontend !== project.stack?.frontend || spec.stack?.backend !== project.stack?.backend ||
    spec.stack?.framework !== project.stack?.framework || spec.stack?.app !== project.stack?.app ||
    JSON.stringify(spec.stack?.files ?? []) !== JSON.stringify(project.stack?.files ?? []))
    throw new WorkspaceReadError('Visual check does not match the authorized snapshot.')
  if (!spec.stack) return auditVisual(cwd, project, spec, signal, reviewer)
  const pair = await launchVisualProject(project, signal, sandbox)
  try { return await auditVisual(cwd, pair.project, spec, signal, reviewer) }
  finally { await pair.close() }
}
