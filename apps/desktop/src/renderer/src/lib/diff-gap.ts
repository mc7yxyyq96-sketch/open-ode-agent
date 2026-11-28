/**
 * BL-103b: gap rows between diff hunks. Core writes `… 12 unchanged lines` between the hunks of an
 * Edit/Write diff, the review panel's folds say `12 unchanged lines`, and a bare `…` / `@@ fn()` comes
 * from git hunks. This turns them into the label shown in the UI language.
 */
import { tn } from '../i18n'

const UNCHANGED_RE = /^(?:(?:…|\.\.\.) )?(\d+) unchanged lines?$/

/** Hidden line count of a gap row, when it says how many lines it stands for. */
export function gapCount(text: string): number | undefined {
  const m = UNCHANGED_RE.exec(text.trim())
  return m ? Number(m[1]) : undefined
}

/** What a gap row shows: "⋯" for a bare ellipsis, "12 unchanged lines" (translated), otherwise the text as is. */
export function gapLabel(text: string): string {
  const t = text.trim()
  if (t === '…' || t === '...' || t === '') return '⋯'
  const n = gapCount(t)
  return n === undefined ? t : tn(n, '{n} unchanged line', '{n} unchanged lines')
}
