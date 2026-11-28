import fs from 'node:fs'
import path from 'node:path'
import type { SessionStore } from '../session/store'
import type { ToolContext } from './types'

const READ_TRACKED_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'ApplyPatch'])
const MTIME_TOLERANCE_MS = 2

/** Resolve symlinks on the deepest existing ancestor of `abs`, preserving non-existent trailing segments. */
export function realpathOrAncestor(abs: string): string {
  const resolved = path.resolve(abs)
  let cur = resolved
  const tail: string[] = []
  for (;;) {
    try {
      const real = fs.realpathSync(cur)
      return tail.length ? path.join(real, ...tail.reverse()) : real
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) return resolved
      tail.push(path.basename(cur))
      cur = parent
    }
  }
}

export function canonicalFileKey(abs: string): string {
  return realpathOrAncestor(path.resolve(abs))
}

/**
 * Resolve `p` against `cwd`. When `p` is already lexically inside `cwd`, keep that lexical form;
 * when `p` traverses an OS symlink alias for the same workspace (e.g. macOS `/var/folders` vs `/private/var/folders`),
 * project it onto `cwd` so permission rules, relative display paths, and read tracking agree.
 */
export function resolveWorkspacePath(cwd: string, p: string): string {
  const cwdAbs = path.resolve(cwd)
  const raw = path.resolve(cwdAbs, p)
  if (raw === cwdAbs || raw.startsWith(cwdAbs + path.sep)) return raw
  const realCwd = realpathOrAncestor(cwdAbs)
  const realRaw = realpathOrAncestor(raw)
  if (realRaw === realCwd) return cwdAbs
  if (realRaw.startsWith(realCwd + path.sep)) return path.join(cwdAbs, path.relative(realCwd, realRaw))
  return raw
}

/**
 * `Set<string>` that canonicalizes symlink aliases for `.has()` / `.delete()` and tracks file `mtimeMs`
 * so `Edit` / `Write` catch external modifications without losing state across session rebuilds.
 */
export class TrackedReadFiles extends Set<string> {
  private readonly canonical = new Set<string>()
  private readonly mtimes = new Map<string, number>()

  override add(value: string): this {
    super.add(value)
    this.canonical.add(canonicalFileKey(value))
    return this
  }

  override has(value: string): boolean {
    return super.has(value) || this.canonical.has(canonicalFileKey(value))
  }

  override delete(value: string): boolean {
    const key = canonicalFileKey(value)
    this.mtimes.delete(key)
    const removedCanon = this.canonical.delete(key)
    const removedRaw = super.delete(value)
    return removedRaw || removedCanon
  }

  override clear(): void {
    super.clear()
    this.canonical.clear()
    this.mtimes.clear()
  }

  recordMtime(abs: string, mtimeMs?: number): void {
    this.add(abs)
    const key = canonicalFileKey(abs)
    if (typeof mtimeMs === 'number' && Number.isFinite(mtimeMs)) {
      this.mtimes.set(key, mtimeMs)
      return
    }
    try {
      this.mtimes.set(key, fs.statSync(abs).mtimeMs)
    } catch {
      this.mtimes.delete(key)
    }
  }

  recordedMtime(abs: string): number | undefined {
    return this.mtimes.get(canonicalFileKey(abs))
  }
}

function extractPatchPaths(patch: string): string[] {
  const out: string[] = []
  for (const line of patch.split(/\r?\n/)) {
    const v4a = /^\*\*\* (?:Update|Add|Delete) File:\s+(.+)$/.exec(line) ?? /^\*\*\* Move to:\s+(.+)$/.exec(line)
    if (v4a) {
      out.push(v4a[1]!.trim())
      continue
    }
    const uni = /^(?:\+\+\+|---)\s+(?:[ab]\/)?([^\t\r\n]+)$/.exec(line)
    if (uni && uni[1] !== '/dev/null') out.push(uni[1]!.trim())
  }
  return out
}

/** Hydrate `readFiles` from stored `Read` / `Edit` / `Write` / `ApplyPatch` tool calls in the session transcript. */
export function createSessionReadFiles(store: SessionStore, sessionId: string, cwd: string): TrackedReadFiles {
  const tracked = new TrackedReadFiles()
  const msgs = store.get(sessionId)?.messages ?? []
  const failed = new Set<string>()
  const succeeded = new Set<string>()
  for (const m of msgs) {
    if (m.role !== 'tool' || !Array.isArray(m.content)) continue
    for (const part of m.content as Array<Record<string, unknown>>) {
      if (part?.type !== 'tool-result' || typeof part.toolCallId !== 'string') continue
      const out = part.output as { type?: string; value?: unknown } | undefined
      const isErr = part.isError === true || out?.type === 'error-text' || out?.type === 'error-json'
      if (isErr) failed.add(part.toolCallId)
      else succeeded.add(part.toolCallId)
    }
  }
  for (const m of msgs) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const part of m.content as Array<Record<string, unknown>>) {
      if (part?.type !== 'tool-call' || typeof part.toolName !== 'string' || !READ_TRACKED_TOOLS.has(part.toolName)) continue
      const callId = typeof part.toolCallId === 'string' ? part.toolCallId : ''
      if (failed.has(callId) || (callId && !succeeded.has(callId))) continue
      const input = (part.input ?? {}) as Record<string, unknown>
      const rawPaths: string[] = []
      if (typeof input.file_path === 'string') rawPaths.push(input.file_path)
      else if (typeof input.path === 'string') rawPaths.push(input.path)
      if (part.toolName === 'ApplyPatch' && typeof input.patch === 'string') rawPaths.push(...extractPatchPaths(input.patch))
      for (const rp of rawPaths) {
        const abs = resolveWorkspacePath(cwd, rp)
        tracked.recordMtime(abs)
      }
    }
  }
  return tracked
}

export function wasFileRead(ctx: ToolContext, abs: string): boolean {
  if (ctx.readFiles.has(abs)) return true
  const canon = canonicalFileKey(abs)
  if (ctx.readFiles.has(canon)) return true
  for (const existing of ctx.readFiles) {
    if (canonicalFileKey(existing) === canon) return true
  }
  return false
}

export function markFileRead(ctx: ToolContext, abs: string, mtimeMs?: number): void {
  if (ctx.readFiles instanceof TrackedReadFiles) ctx.readFiles.recordMtime(abs, mtimeMs)
  else ctx.readFiles.add(abs)
}

export function markFileWritten(ctx: ToolContext, abs: string): void {
  markFileRead(ctx, abs)
}

export function refreshWrittenFiles(ctx: ToolContext, paths: readonly string[]): void {
  if (!(ctx.readFiles instanceof TrackedReadFiles)) return
  for (const p of paths) {
    if (ctx.readFiles.has(p)) ctx.readFiles.recordMtime(p)
  }
}

/** Non-empty error message when `abs` was modified on disk outside the agent since it was last read/written. */
export function externalModifyError(ctx: ToolContext, abs: string, displayPath: string): string | undefined {
  if (!(ctx.readFiles instanceof TrackedReadFiles)) return undefined
  const recorded = ctx.readFiles.recordedMtime(abs)
  if (recorded === undefined) return undefined
  try {
    const now = fs.statSync(abs).mtimeMs
    if (now > recorded + MTIME_TOLERANCE_MS) {
      return `File ${displayPath} has been modified since it was last read. Read it again before editing so external changes are not lost.`
    }
  } catch {
    // missing or unreadable files are handled by the caller's normal fs path
  }
  return undefined
}
