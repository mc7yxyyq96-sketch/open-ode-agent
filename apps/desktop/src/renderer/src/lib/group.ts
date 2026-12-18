import { todoSnapshot } from '@ode/core/todo-history'
import { t as tr, tn } from '../i18n'
import type { ChatItem } from '@ode/client'

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
export type Row =
  | { kind: 'item'; id: string; item: ChatItem }
  | { kind: 'explore'; id: string; items: ToolItem[] }
  | { kind: 'todo'; id: string; item: ToolItem }

/** Read-only lookups that collapse into one "Explored …" row. */
export const EXPLORE_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'RepoMap', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'FindReferences', 'GoToDefinition', 'TypeInfo', 'Symbols'])

const groupable = (it: ChatItem): boolean =>
  it.kind === 'tool' && EXPLORE_TOOLS.has(it.name) && (it.status === 'done' || it.status === 'running') && !it.hooks?.some((h) => h.outcome !== 'ok') && !it.images?.length

/**
 * Turn chat items into display rows: consecutive Read/Grep/Glob calls (two or more) become one
 * explore group; failed or denied lookups stay on their own so they are visible; TodoWrite becomes
 * a compact plan row.
 */
export function groupRows(items: ChatItem[]): Row[] {
  const rows: Row[] = []
  let run: ToolItem[] = []
  const flush = () => {
    if (run.length >= 2) rows.push({ kind: 'explore', id: `x-${run[0]!.id}`, items: run })
    else for (const t of run) rows.push({ kind: 'item', id: t.id, item: t })
    run = []
  }
  for (const it of items) {
    if (groupable(it)) {
      run.push(it as ToolItem)
      continue
    }
    flush()
    if (it.kind === 'tool' && it.name === 'TodoWrite' && it.status === 'done' && !it.isError && todoSnapshot(it.input)) rows.push({ kind: 'todo', id: it.id, item: it })
    else rows.push({ kind: 'item', id: it.id, item: it })
  }
  flush()
  return rows
}

/** Fold keeps one current plan row per request. Raw tool history stays in the work canvas. */
export function concisePlanRows(rows: Row[]): Row[] {
  let latest = false
  const hidden = new Set<Row>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.kind === 'item' && (row.item.kind === 'auto-continue' || row.item.kind === 'user' && !row.item.steered)) latest = false
    if (row.kind === 'todo') {
      if (latest) hidden.add(row)
      latest = true
    }
  }
  return hidden.size ? rows.filter((r) => !hidden.has(r)) : rows
}

/** "Explored 3 files, 2 searches" (or "Exploring …" while a call is still running). */
/** outline / symbol / impact lookups, counted apart from searches */
const CODE_LOOKUPS = new Set(['CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'FindReferences', 'GoToDefinition', 'TypeInfo', 'Symbols'])

export function exploreSummary(items: ToolItem[]): string {
  const files = new Set(items.filter((t) => t.name === 'Read').map((t) => String(t.input?.file_path ?? '')))
  const lookups = items.filter((t) => CODE_LOOKUPS.has(t.name)).length
  const searches = items.filter((t) => t.name !== 'Read' && !CODE_LOOKUPS.has(t.name)).length
  const parts: string[] = []
  if (files.size) parts.push(tn(files.size, '{n} file', '{n} files'))
  if (searches) parts.push(tn(searches, '{n} search', '{n} searches'))
  if (lookups) parts.push(tn(lookups, '{n} code lookup', '{n} code lookups'))
  const running = items.some((t) => t.status === 'running')
  const what = parts.join(tr(', '))
  return running ? tr('Exploring {what}', { what }) : tr('Explored {what}', { what })
}
