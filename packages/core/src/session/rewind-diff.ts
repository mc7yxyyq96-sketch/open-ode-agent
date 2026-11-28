/**
 * INV-2f 「时光倒流」 slice 6: per-file diff preview for the rewind / new-attempt dialogs and restore points — what a
 * file will look like after going back (now → then). Capped (large or binary files are summarized), and secret-looking
 * values are replaced by `[REDACTED]` on both sides before diffing, so a preview never shows one.
 */
import fs from 'node:fs'
import { unifiedDiff } from '../review/linediff'
import { redactDisplay } from '../secrets/redact-display'
import type { CheckpointStore, FileSnapshot } from './checkpoints'
import { locateStep, stepScope } from './step-rewind'

export const DIFF_PREVIEW_MAX_BYTES = 256 * 1024
export const DIFF_PREVIEW_MAX_LINES = 400

export interface FileDiffPreview {
  path: string
  /** text: `diff` is set; binary / too-large: only sizes; unavailable: no snapshot (too large when recorded, or missing) */
  kind: 'text' | 'binary' | 'too-large' | 'unavailable' | 'same'
  /** the file now / after going back (null = does not exist) */
  bytes: { now: number | null; then: number | null }
  adds: number
  dels: number
  /** unified diff now → then (redacted; at most DIFF_PREVIEW_MAX_LINES lines) */
  diff?: string
  truncated?: true
  /** how many secret-looking values were hidden */
  redacted?: number
}

/** where a rewind / attempt from message `index` or tool call `step` (or restore point `point`) takes `file` */
export function rewindTarget(cps: CheckpointStore, sessionId: string, at: { index?: number; step?: string; point?: number }, file: string): FileSnapshot | undefined {
  if (at.point !== undefined) {
    const f = cps.list(sessionId).find((c) => c.index === at.point && c.restore)?.files[file]
    return f && { before: f.before }
  }
  if (at.step) {
    const loc = locateStep(cps, sessionId, at.step)
    return loc ? stepScope(loc.all, loc.cp, loc.position).first.get(file) : undefined
  }
  for (const cp of cps.list(sessionId).filter((c) => c.index >= (at.index ?? Infinity) && c.index >= 0)) if (cp.files[file]) return cp.files[file]
  return undefined
}

/** hide secret-looking values (INV-3a: the shared display redaction, `redactDisplay` in secrets/redact-display.ts) */
export function redactForPreview(text: string): { text: string; count: number } {
  return redactDisplay(text)
}

const binary = (b: Buffer) => b.subarray(0, 8192).includes(0)

/** the preview of `file` going from what is on disk now to `target` (a blob hash; null = deleted) */
export function fileDiffPreview(cps: CheckpointStore, file: string, target: FileSnapshot | undefined, label = file): FileDiffPreview {
  // only files the rewind / point actually takes back are read (never an arbitrary path)
  if (!target || target.tooLarge) return { path: label, kind: 'unavailable', bytes: { now: null, then: null }, adds: 0, dels: 0 }
  let now: Buffer | null = null
  try {
    if (fs.statSync(file).size > DIFF_PREVIEW_MAX_BYTES * 4) return { path: label, kind: 'too-large', bytes: { now: fs.statSync(file).size, then: null }, adds: 0, dels: 0 }
    now = fs.readFileSync(file)
  } catch {}
  const then = target.before === null ? null : (cps.getBlob(target.before) ?? undefined)
  if (then === undefined) return { path: label, kind: 'unavailable', bytes: { now: now?.length ?? null, then: null }, adds: 0, dels: 0 }
  const bytes = { now: now?.length ?? null, then: then?.length ?? null }
  if (now && then && now.equals(then)) return { path: label, kind: 'same', bytes, adds: 0, dels: 0 }
  if ((now && binary(now)) || (then && binary(then))) return { path: label, kind: 'binary', bytes, adds: 0, dels: 0 }
  if ((now?.length ?? 0) > DIFF_PREVIEW_MAX_BYTES || (then?.length ?? 0) > DIFF_PREVIEW_MAX_BYTES) return { path: label, kind: 'too-large', bytes, adds: 0, dels: 0 }
  const a = redactForPreview(now?.toString('utf8') ?? '')
  const b = redactForPreview(then?.toString('utf8') ?? '')
  const d = unifiedDiff(a.text, b.text, { context: 3 })
  const lines = d.diff.split('\n')
  const cut = lines.length > DIFF_PREVIEW_MAX_LINES
  const redacted = Math.max(a.count, b.count)
  return { path: label, kind: 'text', bytes, adds: d.adds, dels: d.dels, diff: cut ? lines.slice(0, DIFF_PREVIEW_MAX_LINES).join('\n') : d.diff, ...(cut ? { truncated: true as const } : {}), ...(redacted ? { redacted } : {}) }
}
