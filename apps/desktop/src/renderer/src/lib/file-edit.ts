// FE-a: pure helpers for the editable file panel (ui/FileEditor.tsx). No Node, no @ode/core values: the renderer only
// explains — the server (core `openForEdit` / `editFileWithPoint`) decides what can be edited and refuses the rest.
import type { DiffLine } from '@ode/client'
import type { EditRefusal } from '@ode/core'
import { diffLines, diffRows, type LineDiff } from './line-diff'

/** the save diff as rows for `<Diff>` (before → after; 3 context lines, long unchanged stretches folded) */
export function editDiff(before: string, after: string, context = 3): { lines: DiffLine[]; added: number; removed: number; blocks: number; d: LineDiff } {
  const d = diffLines(before, after)
  const lines: DiffLine[] = diffRows(d, context).map((r) =>
    r.t === 'fold'
      ? { n: '', sign: '…', text: `… ${r.n} unchanged ${r.n === 1 ? 'line' : 'lines'}` }
      : { n: String(r.k === 'del' ? r.a : r.b), sign: r.k === 'add' ? '+' : r.k === 'del' ? '-' : ' ', text: r.text },
  )
  return { lines, added: d.added, removed: d.removed, blocks: d.blocks, d }
}

/** "+3 −1" counts without building rows (cheap enough per keystroke for files the panel accepts) */
export function editCounts(before: string, after: string): { added: number; removed: number } {
  if (before === after) return { added: 0, removed: 0 }
  const d = diffLines(before, after)
  return { added: d.added, removed: d.removed }
}

/** why the panel won't edit a file: a title and a sentence, English keys (translated where shown) */
export const EDIT_REFUSAL: Record<EditRefusal | 'no-chat' | 'conflict', { title: string; why: string }> = {
  secret: { title: "Secret files aren't edited here", why: 'It looks like a key, token or .env file. Ode Agent never opens those for editing, so a typo or a screenshot can’t leak them.' },
  outside: { title: 'Outside this project', why: 'Only files inside the chat’s folder can be edited — not through “..”, an absolute path or a link that points elsewhere.' },
  denied: { title: 'Blocked by a deny rule', why: 'A Read deny rule in your settings covers this file.' },
  'edit-denied': { title: 'Blocked by a deny rule', why: 'An Edit deny rule in your settings covers this file.' },
  vcs: { title: 'Managed by git', why: 'Files inside .git are changed with git commands, not by hand.' },
  binary: { title: 'Binary file', why: 'Only text can be edited here.' },
  encoding: { title: 'Not UTF-8 text', why: 'Saving it here could change characters, so it is left alone. Use an editor that knows its encoding.' },
  'too-large': { title: 'Too large to edit here', why: 'Files over 512 KB stay read-only in this panel so it stays fast. Open it in your editor.' },
  missing: { title: 'File not found', why: 'It may have been moved or deleted.' },
  'not-a-file': { title: 'Not a file', why: 'This is a folder.' },
  'no-chat': { title: 'Open a chat to edit', why: 'Every save is kept as a 时光倒流 restore point of a chat, so editing needs one open.' },
  conflict: { title: 'Changed on disk', why: 'The file changed after you opened it.' },
}

/** the indentation a Tab inserts: the file's own (tab, 4 or 2 spaces), from its first indented lines */
export function indentUnit(text: string): string {
  let spaces = 0
  let tabs = 0
  const widths = new Map<number, number>()
  let seen = 0
  for (const line of text.split('\n')) {
    if (seen > 400) break
    const m = /^([ \t]+)\S/.exec(line)
    if (!m) continue
    seen++
    if (m[1]!.startsWith('\t')) tabs++
    else {
      spaces++
      const n = m[1]!.length
      widths.set(n, (widths.get(n) ?? 0) + 1)
    }
  }
  if (tabs > spaces) return '\t'
  if (!spaces) return '  '
  const odd2 = [...widths].filter(([n]) => n % 4 === 2).reduce((s, [, c]) => s + c, 0)
  return odd2 > 0 ? '  ' : '    '
}

/** line and column (1-based) of a caret offset */
export function caretPos(text: string, at: number): { line: number; col: number } {
  let line = 1
  let last = -1
  for (let i = text.indexOf('\n'); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) (line++, (last = i))
  return { line, col: at - last }
}

/** line numbers for the gutter as one string (a single text node, cheap for 10k+ lines) */
export const gutterText = (lines: number) => Array.from({ length: Math.max(1, lines) }, (_, i) => i + 1).join('\n')

/** a draft survives switching files / panels (kept per chat + file, never written anywhere) */
export interface Draft {
  base: string
  baseHash: string
  text: string
}
const drafts = new Map<string, Draft>()
const draftKey = (sessionId: string, path: string) => `${sessionId}\u0000${path}`
export const draftOf = (sessionId: string, path: string) => drafts.get(draftKey(sessionId, path))
export function keepDraft(sessionId: string, path: string, d: Draft | undefined): void {
  if (!d || d.text === d.base) drafts.delete(draftKey(sessionId, path))
  else drafts.set(draftKey(sessionId, path), d)
}

/** has the file on disk moved on from the version the editor opened? (size or mtime; the save's hash check is the real guard) */
export function diskMoved(opened: { size: number; mtimeMs: number }, now: { ok: boolean; size?: number; mtimeMs?: number } | undefined): boolean {
  if (!now) return false
  if (!now.ok) return true
  return now.size !== opened.size || now.mtimeMs !== opened.mtimeMs
}
