import type { ChatItem, DiffLine, ReviewRow } from '@ode/client'

/** BL-041 desktop helpers for the review dialog (pure, unit-tested). */

export interface ReviewPoint {
  /** stored index of the user message that started the turn */
  index: number
  /** distinct files the turn's Edit/Write calls changed */
  files: number
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'RenameSymbol', 'MoveFile'])

/** BL-072d: RenameSymbol / MoveFile list one block per file ("a.ts (2 edits)", "a.ts → b.ts (moved…)", "c.ts (deleted)") */
export function changedPaths(name: string, input: any, output: string | undefined, id = ''): string[] {
  const fallback = [String(input?.file_path ?? input?.path ?? input?.from ?? id)]
  if (name !== 'RenameSymbol' && name !== 'MoveFile') return fallback
  const out: string[] = []
  for (const line of (output ?? '').split('\n').slice(1)) {
    const m = /^(\S.*?)(?: → (\S.*?))? \((?:moved|new file|replaced|deleted|\d+ edits?)\b/.exec(line)
    if (m) out.push(m[1]!, ...(m[2] ? [m[2]] : []))
  }
  return out.length ? out : fallback
}

/**
 * Where the "Review changes" pill sits: the last answer of every finished turn whose Edit/Write calls
 * succeeded, keyed by that answer's id. A turn still running gets no pill.
 */
export function reviewPoints(items: ChatItem[], busy: boolean): Map<string, ReviewPoint> {
  const out = new Map<string, ReviewPoint>()
  let index: number | undefined
  let files = new Set<string>()
  let answer: string | undefined
  const close = () => {
    if (answer && index !== undefined && files.size) out.set(answer, { index, files: files.size })
  }
  for (const it of items) {
    if (it.kind === 'user' && !it.steered) {
      close()
      index = it.index
      files = new Set()
      answer = undefined
    } else if (it.kind === 'tool' && EDITS.has(it.name) && it.status === 'done' && !it.isError) for (const f of changedPaths(it.name, it.input, it.output, it.id)) files.add(f)
    else if (it.kind === 'assistant' && !it.streaming && it.text.trim()) answer = it.id
  }
  if (!busy) close()
  return out
}

/** Display rows (folded) whose source line falls in [a, b] — what the gutter highlights. */
export function rowsIn(rows: ReviewRow[], a: number, b: number): Set<number> {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  const out = new Set<number>()
  rows.forEach((r, i) => r.src !== undefined && r.src >= lo && r.src <= hi && out.add(i))
  return out
}

/** Extend a click into a selection: shift-click grows it from the anchor, a plain click starts over (or clears it). */
export function nextSelection(cur: { a: number; b: number } | null, src: number, shift: boolean): { a: number; b: number } | null {
  if (shift && cur) return { a: cur.a, b: src }
  if (cur && cur.a === src && cur.b === src) return null
  return { a: src, b: src }
}

/** "+12 −3" style counts; undefined when there is nothing to show. */
export const lineCounts = (adds?: number, dels?: number) => (adds || dels ? { adds: adds ?? 0, dels: dels ?? 0 } : undefined)

/** Lines of the full diff a comment quotes. */
export const quoteOf = (lines: DiffLine[], a: number, b: number) => lines.slice(Math.min(a, b), Math.max(a, b) + 1)
