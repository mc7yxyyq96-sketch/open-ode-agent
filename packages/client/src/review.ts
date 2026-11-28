import type { DiffLine } from './diff'

/** Pure helpers for the review panel (BL-041): file tree, folding unchanged lines, comments → agent message. */

export interface TreeNode<F extends { path: string } = { path: string }> {
  /** label: one segment, or several joined with `/` when a folder holds only one folder */
  name: string
  /** full path of the folder or file */
  path: string
  children: TreeNode<F>[]
  file?: F
}

/** Nest paths into folders (folders first, then files, by name); chains of single folders are merged (`src/lib`). */
export function buildFileTree<F extends { path: string }>(files: F[]): TreeNode<F>[] {
  const root: TreeNode<F> = { name: '', path: '', children: [] }
  for (const f of files) {
    const segs = f.path.split('/').filter(Boolean)
    let cur = root
    segs.forEach((seg, i) => {
      const p = segs.slice(0, i + 1).join('/')
      const last = i === segs.length - 1
      let next = cur.children.find((c) => c.name === seg && !c.file === !last)
      if (!next) {
        next = { name: seg, path: p, children: [], ...(last ? { file: f } : {}) }
        cur.children.push(next)
      }
      cur = next
    })
  }
  const tidy = (n: TreeNode<F>): TreeNode<F> => {
    let node = n
    while (!node.file && node.children.length === 1 && !node.children[0]!.file && node !== root) {
      const only = node.children[0]!
      node = { name: `${node.name}/${only.name}`, path: only.path, children: only.children }
    }
    node.children = node.children.map(tidy).sort((a, b) => (!a.file !== !b.file ? (a.file ? 1 : -1) : a.name.localeCompare(b.name)))
    return node
  }
  return tidy(root).children
}

export interface TreeRow<F extends { path: string } = { path: string }> {
  node: TreeNode<F>
  depth: number
  folder: boolean
  open: boolean
}

/** Visible rows of a tree; folders in `collapsed` hide their contents. */
export function flattenTree<F extends { path: string }>(nodes: TreeNode<F>[], collapsed: ReadonlySet<string> = new Set(), depth = 0): TreeRow<F>[] {
  const out: TreeRow<F>[] = []
  for (const n of nodes) {
    const folder = !n.file
    const open = folder && !collapsed.has(n.path)
    out.push({ node: n, depth, folder, open })
    if (open) out.push(...flattenTree(n.children, collapsed, depth + 1))
  }
  return out
}

/** Files in tree order (for next/previous file navigation). */
export const treeFiles = <F extends { path: string }>(nodes: TreeNode<F>[]): F[] => nodes.flatMap((n) => (n.file ? [n.file] : treeFiles(n.children)))

/** A display row: a diff line, or a fold standing in for `hidden` unchanged lines (`id` = its first line's index). */
export type ReviewRow = DiffLine & { src?: number; fold?: { id: number; hidden: number } }

/**
 * Fold long runs of unchanged lines, keeping `context` lines next to each change. Runs whose id is in
 * `expanded` stay open. Every row keeps `src`, its index in `lines`, so selections survive re-folding.
 */
export function foldContext(lines: DiffLine[], o: { context?: number; expanded?: ReadonlySet<number>; minHidden?: number } = {}): ReviewRow[] {
  const ctx = o.context ?? 3
  const minHidden = o.minHidden ?? 4
  const out: ReviewRow[] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i]!.sign !== ' ') {
      out.push({ ...lines[i]!, src: i })
      i++
      continue
    }
    let j = i
    while (j < lines.length && lines[j]!.sign === ' ') j++
    const keepTop = i === 0 ? 0 : ctx
    const keepBottom = j === lines.length ? 0 : ctx
    const hidden = j - i - keepTop - keepBottom
    if (hidden >= minHidden && !o.expanded?.has(i)) {
      for (let k = i; k < i + keepTop; k++) out.push({ ...lines[k]!, src: k })
      out.push({ n: '', sign: '…', text: `${hidden} unchanged line${hidden === 1 ? '' : 's'}`, fold: { id: i, hidden } })
      for (let k = j - keepBottom; k < j; k++) out.push({ ...lines[k]!, src: k })
    } else for (let k = i; k < j; k++) out.push({ ...lines[k]!, src: k })
    i = j
  }
  return out
}

export interface LineRef {
  side: 'new' | 'old'
  start: number
  end: number
}

/** The file lines a selection of diff lines covers: new-side numbers, or old-side when only removed lines are picked. */
export function selectionRef(lines: DiffLine[]): LineRef | undefined {
  const real = lines.filter((l) => l.sign !== '…' && l.n)
  if (!real.length) return undefined
  const side = real.every((l) => l.sign === '-') ? 'old' : 'new'
  const ns = real.filter((l) => (side === 'old' ? true : l.sign !== '-')).map((l) => Number(l.n))
  return { side, start: Math.min(...ns), end: Math.max(...ns) }
}

export const formatRef = (path: string, r: LineRef) => `${path}:${r.start}${r.end !== r.start ? `-${r.end}` : ''}${r.side === 'old' ? ' (removed lines)' : ''}`

export interface ReviewComment {
  id: string
  path: string
  ref: LineRef
  /** the selected diff lines, quoted in the message */
  quote: DiffLine[]
  text: string
}

const MAX_QUOTE = 12
const fence = (body: string) => '`'.repeat(Math.max(3, ...[...body.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
const SCOPE_WORDS: Record<string, string> = { turn: 'from your last turn', session: 'from this session', tree: 'in the working tree' }

/**
 * The message "Send to agent" posts (as a steer while a turn runs): every comment with its file:line
 * reference and the quoted lines, grouped in the order they were written.
 */
export function reviewMessage(comments: ReviewComment[], scope?: string): string {
  const head = `I reviewed the changes${scope && SCOPE_WORDS[scope] ? ` ${SCOPE_WORDS[scope]}` : ''} and left ${comments.length} comment${comments.length === 1 ? '' : 's'}. Please address ${comments.length === 1 ? 'it' : 'each one'} by editing the files, then summarize what you changed.`
  const items = comments.map((c, i) => {
    const shown = c.quote.slice(0, MAX_QUOTE)
    const body = shown.map((l) => `${l.sign === ' ' ? ' ' : l.sign} ${l.text}`).join('\n') + (c.quote.length > MAX_QUOTE ? `\n… ${c.quote.length - MAX_QUOTE} more lines` : '')
    const f = fence(body)
    return `${i + 1}. ${formatRef(c.path, c.ref)}\n${f}diff\n${body}\n${f}\n${c.text.trim()}`
  })
  return [head, ...items].join('\n\n')
}
