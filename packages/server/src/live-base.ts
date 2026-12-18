import path from 'node:path'
import { loadLiveProject, liveMatchesCommit, loadVisualProject, validLiveStack, type SessionStore, type VisualSpec } from '@ode/core'
import type { LiveSession } from './live-session'
import type { SendBody } from './protocol-chat'
import { liveReadAccess } from './live-preview-routes'

type Base = NonNullable<SendBody['liveBase']>

export function validLiveBase(base: Base) {
  return base && typeof base === 'object' && Object.keys(base).length === (base.stack ? 3 : 2) &&
    (base.stack === undefined || validLiveStack(base.stack)) &&
    typeof base.entry === 'string' && base.entry.length > 0 && base.entry.length <= 1024 &&
    typeof base.digest === 'string' && /^[a-f0-9]{64}$/.test(base.digest)
}

export { liveMatchesCommit }

// Reopen the entry under the current chat's rules even if the preview panel
// was closed. A preview token is never needed by the planner or the model.
export async function checkLiveBase(l: LiveSession, store: SessionStore, home: string, base: Base, head?: string, visual?: VisualSpec) {
  const cwd = l.cwd
  try {
    const permit = liveReadAccess(l, store, home)
    // A view may be offline while the new task requires servers or vice
    // versa. Revalidate both sets without starting any executable here.
    const original = await loadLiveProject(cwd, base.entry, permit, undefined, base.stack)
    if (original.digest !== base.digest) return 'live_changed'
    const projects = [original]
    if (visual?.stack) projects.push(await loadVisualProject(cwd, visual, permit))
    for (const project of projects) {
      if (head && !await liveMatchesCommit(cwd, project, head)) return 'live_uncommitted'
      if (!await project.current() || l.cwd !== cwd) return 'live_changed'
      const allowed = liveReadAccess(l, store, home)
      if (Array.from(project.assets.keys()).some(name => !allowed(path.join(cwd, name)))) return 'live_changed'
    }
    return
  } catch {
    return 'live_changed'
  }
}
