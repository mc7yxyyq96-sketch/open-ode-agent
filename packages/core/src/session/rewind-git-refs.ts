/**
 * optional git refs for rewind restore points (settings `rewind.gitRefs`, user file only, off by default).
 * In a git project each restore point can also be kept as a commit under `refs/agent/rewind/<chat>/<n>`: the HEAD tree
 * with the point's files as they were just before the rewind (a file that did not exist is left out). So `git show`,
 * `git diff`, `git checkout <ref> -- file` and other git tools can reach it, and `git gc` keeps it while the ref exists.
 * Plumbing only, with a throwaway index file: HEAD, branches, your index, working tree and stash are never touched,
 * and only refs under `refs/agent/rewind/` are ever created or deleted. Any git failure just means no ref.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Checkpoint, CheckpointStore } from './checkpoints'

export const REWIND_REF_PREFIX = 'refs/agent/rewind'

const ident = { GIT_AUTHOR_NAME: 'Open Ode Agent', GIT_AUTHOR_EMAIL: 'agent@localhost', GIT_COMMITTER_NAME: 'Open Ode Agent', GIT_COMMITTER_EMAIL: 'agent@localhost' }
function git(cwd: string, args: string[], o: { env?: Record<string, string>; input?: Buffer } = {}): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...o.env }, input: o.input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000 }).trim()
}
const safeId = (id: string) => id.replace(/[^\w-]/g, '_').slice(0, 80)
export const rewindRefName = (sessionId: string, pointId: number) => `${REWIND_REF_PREFIX}/${safeId(sessionId)}/${Math.abs(pointId)}`

/** keep restore point `pointId` as a ref; undefined when not a git project, git fails, or no file of it is inside the repo */
export function writeRestorePointRef(o: { cwd: string; cps: CheckpointStore; sessionId: string; pointId: number }): { ref: string; commit: string; files: number } | undefined {
  const point: Checkpoint | undefined = o.cps.list(o.sessionId).find((c) => c.index === o.pointId && c.restore)
  if (!point) return undefined
  let tmp: string | undefined
  try {
    const top = git(o.cwd, ['rev-parse', '--show-toplevel'])
    const realTop = fs.realpathSync(top)
    let head: string | undefined
    try {
      head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
    } catch {
      head = undefined
    }
    tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rwref-')), 'index')
    const env = { ...ident, GIT_INDEX_FILE: tmp }
    git(top, head ? ['read-tree', head] : ['read-tree', '--empty'], { env })
    let n = 0
    for (const [abs, f] of Object.entries(point.files)) {
      let real = abs
      try {
        real = fs.realpathSync(path.dirname(abs)) + path.sep + path.basename(abs)
      } catch {}
      const rel = path.relative(realTop, real)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).includes('.git')) continue
      const relGit = rel.split(path.sep).join('/')
      if (f.before === null) {
        git(top, ['update-index', '--force-remove', '--', relGit], { env })
        n++
        continue
      }
      const data = f.before ? o.cps.getBlob(f.before) : undefined
      if (!data) continue
      const sha = git(top, ['hash-object', '-w', '--stdin'], { input: data })
      let mode = '100644'
      try {
        if (fs.statSync(abs).mode & 0o111) mode = '100755'
      } catch {}
      git(top, ['update-index', '--add', '--cacheinfo', `${mode},${sha},${relGit}`], { env })
      n++
    }
    if (!n) return undefined
    const tree = git(top, ['write-tree'], { env })
    const msg = `agent rewind restore point ${Math.abs(o.pointId)} (${point.restore!.kind}): ${point.restore!.prompt.replace(/\s+/g, ' ').slice(0, 72)}`
    const commit = git(top, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', msg], { env: ident })
    const ref = rewindRefName(o.sessionId, o.pointId)
    git(top, ['update-ref', ref, commit])
    return { ref, commit, files: n }
  } catch {
    return undefined
  } finally {
    if (tmp) fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
  }
}

/** drop this chat's refs whose restore point is gone; only under `refs/agent/rewind/<chat>/`; returns how many went */
export function pruneRestorePointRefs(o: { cwd: string; cps: CheckpointStore; sessionId: string }): number {
  try {
    const top = git(o.cwd, ['rev-parse', '--show-toplevel'])
    const base = `${REWIND_REF_PREFIX}/${safeId(o.sessionId)}/`
    const live = new Set(o.cps.list(o.sessionId).filter((c) => c.index < 0 && c.restore).map((c) => rewindRefName(o.sessionId, c.index)))
    let n = 0
    for (const ref of git(top, ['for-each-ref', '--format=%(refname)', base]).split('\n').filter(Boolean)) {
      if (!ref.startsWith(base) || live.has(ref)) continue
      git(top, ['update-ref', '-d', ref])
      n++
    }
    return n
  } catch {
    return 0
  }
}

/**
 * A deleted chat's refs: all of `refs/agent/rewind/<chat>/`, whatever the setting says now (its restore points went with
 * the chat, so nothing could reach or prune them any more). Tries each folder in turn (the chat's, then the main checkout
 * of its task worktree, which may be gone); only refs under that prefix are ever deleted. Returns how many went.
 */
export function dropChatRewindRefs(folders: Array<string | undefined>, sessionId: string): number {
  const base = `${REWIND_REF_PREFIX}/${safeId(sessionId)}/`
  for (const cwd of new Set(folders.filter((f): f is string => !!f))) {
    let refs: string[]
    try {
      refs = git(cwd, ['for-each-ref', '--format=%(refname)', base]).split('\n').filter((r) => r.startsWith(base))
    } catch {
      continue // not a git project (or the folder is gone): try the next one
    }
    let n = 0
    for (const ref of refs) {
      try {
        git(cwd, ['update-ref', '-d', ref])
        n++
      } catch {}
    }
    return n
  }
  return 0
}

/** after a rewind / undo: keep the new point as a ref and drop refs of points that are gone (only when turned on) */
export function syncRestorePointRefs(o: { on: boolean | undefined; cwd: string; cps: CheckpointStore; sessionId: string; pointId?: number }): { ref?: string; pruned: number } {
  if (!o.on) return { pruned: 0 }
  const w = o.pointId !== undefined ? writeRestorePointRef({ cwd: o.cwd, cps: o.cps, sessionId: o.sessionId, pointId: o.pointId }) : undefined
  return { ...(w ? { ref: w.ref } : {}), pruned: pruneRestorePointRefs(o) }
}
