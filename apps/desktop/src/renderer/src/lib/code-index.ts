// BL-070c: words for the Code index page (Settings → Code index). Pure, so the copy is unit-tested in en and zh.
import type { CodeIndexClearResponse, CodeIndexResponse } from '@ode/server'
import { formatBytes } from '../../../shared/data-folder'
import { t, tn } from '../i18n'
import { relTime } from './dates'

export type CodeLangId = 'ts' | 'js' | 'py' | 'go' | 'rust' | 'java' | 'c' | 'cpp'
export const CODE_LANG_LABEL: Record<CodeLangId, string> = { ts: 'TypeScript', js: 'JavaScript', py: 'Python', go: 'Go', rust: 'Rust', java: 'Java', c: 'C', cpp: 'C++' }

export type Tone = 'ok' | 'warn' | 'muted'

const num = (n: number) => n.toLocaleString('en-US')

/** the folder card's title line */
export function indexHeadline(s: CodeIndexResponse, now = Date.now()): { tone: Tone; title: string; detail: string } {
  const b = s.memory.build
  if (s.rebuilding) return { tone: 'muted', title: t('Indexing…'), detail: t('Reading every source file again from scratch.') }
  if (!b) {
    if (s.disk.exists) return { tone: 'muted', title: t('Saved on disk, not loaded yet'), detail: t('The next code tool call loads it and only re-reads files that changed since {when}.', { when: whenText(s.disk.savedAt!, now) }) }
    return { tone: 'muted', title: t('Not indexed yet'), detail: t('It builds itself the first time the agent uses a code tool here, or press Rebuild index now.') }
  }
  const title = tn(b.files, 'Indexed {count} source file', 'Indexed {count} source files', { count: num(b.files) })
  if (b.truncated) return { tone: 'warn', title, detail: t('This folder has more than {max} source files, so only the first {max} are indexed. Open a subfolder for a complete map.', { max: num(s.limits.maxFiles) }) }
  if (b.background) return { tone: 'ok', title, detail: t('Updated in the background {when} {why}, took {ms}.', { when: whenText(b.at, now), why: reasonText(b.background), ms: msText(b.ms) }) }
  return { tone: 'ok', title, detail: t('Last loaded {when}, took {ms}.', { when: whenText(b.at, now), ms: msText(b.ms) }) }
}

/** BL-070c watch: why a background refresh ran */
export function reasonText(r: 'edit' | 'command' | 'file-watch'): string {
  return r === 'edit' ? t('after the agent edited files') : r === 'command' ? t('after the agent ran a command') : t('after files changed on disk')
}

export type WatchView = { tone: Tone; busy: boolean; text: string[]; last?: string; changed: string[]; more: number }

/** BL-070c watch: the "Kept up to date" row (null = server too old to say) */
export function watchView(s: CodeIndexResponse, now = Date.now()): WatchView | null {
  const w = s.watch
  if (!w) return null
  if (!w.edits && !w.files) return { tone: 'muted', busy: false, text: [t('Off (ODE_CODE_INDEX_WATCH=0): changed files are re-read on the next code tool call instead.')], changed: [], more: 0 }
  const lines: string[] = []
  if (w.edits) lines.push(t('Changed files are re-read in the background after the agent edits them or runs a command, so the next code tool call doesn’t wait.'))
  if (w.files) {
    if (!s.memory.loaded) lines.push(t('Changes made in other apps are watched for once this folder is indexed.'))
    else if (w.watchCapped) lines.push(tn(w.watching, 'Watching the first {count} folder for changes made in other apps.', 'Watching the first {count} folders for changes made in other apps.', { count: num(w.watching) }))
    else lines.push(tn(w.watching, 'Watching {count} folder for changes made in other apps.', 'Watching {count} folders for changes made in other apps.', { count: num(w.watching) }))
  }
  const busy = w.pending || w.running
  let last: string | undefined
  if (busy) last = t('Refreshing…')
  else if (w.last) {
    const what = w.last.parsed ? tn(w.last.parsed, '{count} file re-read', '{count} files re-read', { count: num(w.last.parsed) }) : t('nothing needed re-reading')
    last = t('Last refresh {when} {why}: {what} in {ms}.', { when: whenText(w.last.at, now), why: reasonText(w.last.reason), what, ms: msText(w.last.ms) })
  } else if (s.memory.loaded) last = t('No refresh needed yet.')
  const changed = w.last && !busy ? w.last.changed.slice(0, 3) : []
  const more = w.last && !busy ? Math.max(0, w.last.changed.length - changed.length) : 0
  return { tone: 'ok', busy, text: lines, ...(last ? { last } : {}), changed, more }
}

/** "2m ago" / "just now" */
export function whenText(iso: string, now = Date.now()): string {
  const r = relTime(iso, now)
  if (now - Date.parse(iso) >= 7 * 86400_000) return r // a date, not an amount of time
  return r === t('now') ? t('just now') : t('{t} ago', { t: r })
}

export const msText = (ms: number) => (ms < 1000 ? t('{n} ms', { n: ms }) : t('{n} s', { n: (ms / 1000).toFixed(1) }))

/** the four number tiles */
export function indexTiles(s: CodeIndexResponse): Array<{ key: string; label: string; value: string }> {
  const b = s.memory.build
  return [
    { key: 'files', label: t('Files'), value: b ? num(b.files) : '—' },
    { key: 'decls', label: t('Declarations'), value: b ? num(b.declarations) : '—' },
    { key: 'links', label: t('Links'), value: b ? num(b.edges) : '—' },
    { key: 'disk', label: t('On disk'), value: s.disk.exists ? formatBytes(s.disk.bytes) : '—' },
  ]
}

/** languages, biggest first, with their share (rounded so the bar adds up to 100) */
export function langShares(languages: Partial<Record<string, number>> | undefined): Array<{ lang: string; label: string; n: number; pct: number }> {
  const rows = Object.entries(languages ?? {})
    .filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const total = rows.reduce((a, [, n]) => a + n, 0)
  if (!total) return []
  const out = rows.map(([lang, n]) => ({ lang, label: CODE_LANG_LABEL[lang as CodeLangId] ?? lang, n, pct: Math.max(1, Math.round((n / total) * 100)) }))
  const diff = 100 - out.reduce((a, r) => a + r.pct, 0)
  out[0]!.pct += diff
  return out
}

/** how the last load got its files: re-parsed / from the disk cache / from memory */
export function buildSource(s: CodeIndexResponse): string | null {
  const b = s.memory.build
  if (!b) return null
  const linked = b.graph?.worker ? ' ' + t('Imports and references were linked in a background thread ({ms}).', { ms: msText(b.graph.ms) }) : ''
  return readSource(b) + linked
}

function readSource(b: NonNullable<CodeIndexResponse['memory']['build']>): string {
  const reused = b.files - b.parsed
  if (!b.parsed) return b.fromDisk ? t('All {n} files came from the disk cache: nothing changed since it was saved.', { n: num(b.fromDisk) }) : t('Nothing changed: every file came from memory.')
  const n = num(b.parsed)
  const parsed = b.worker ? tn(b.parsed, '{n} file read in a background thread', '{n} files read in background threads', { n }) : tn(b.parsed, '{n} file read', '{n} files read', { n })
  if (!reused) return t('{parsed}, all of them new or changed.', { parsed })
  return b.fromDisk ? t('{parsed}; {m} unchanged from the disk cache.', { parsed, m: num(b.fromDisk) }) : t('{parsed}; {m} unchanged from memory.', { parsed, m: num(reused) })
}

/** things left out of the index */
export function indexNotes(s: CodeIndexResponse): string[] {
  const b = s.memory.build
  if (!b) return []
  const out: string[] = []
  if (b.skipped) out.push(tn(b.skipped, '{n} file left out: over {kb} KB or past the {max}-file cap.', '{n} files left out: over {kb} KB or past the {max}-file cap.', { kb: Math.round(s.limits.maxFileBytes / 1024), max: num(s.limits.maxFiles) }))
  if (b.truncated) out.push(t('Big folder? Raise the cap with ODE_REPO_MAP_MAX_FILES (up to {max} files) and restart the app.', { max: num(50_000) }))
  if (b.excluded) out.push(tn(b.excluded, '{n} file hidden by your deny rules (the agent can’t read it).', '{n} files hidden by your deny rules (the agent can’t read them).'))
  return out
}

/** the disk-cache rows */
export function diskText(s: CodeIndexResponse, now = Date.now()): { folder: string; all: string } {
  if (!s.disk.on) return { folder: t('The disk cache is off (ODE_REPO_MAP_CACHE=0), so the index is rebuilt after every restart.'), all: '' }
  const folder = s.disk.exists ? t('{size}, saved {when}', { size: formatBytes(s.disk.bytes), when: whenText(s.disk.savedAt!, now) }) : t('Nothing saved for this folder yet.')
  const all = s.cache.folders ? tn(s.cache.folders, '{n} folder, {size} in total', '{n} folders, {size} in total', { size: formatBytes(s.cache.bytes) }) : t('Empty')
  return { folder, all }
}

/** the background-threads row */
export function workerText(w: CodeIndexResponse['workers']): { tone: Tone; text: string } {
  if (!w.configured) return { tone: 'muted', text: t('Off: files are read on the main thread (fine for small folders).') }
  if (w.failed) return { tone: 'warn', text: t('Turned themselves off ({why}); files are read on the main thread instead.', { why: w.failed }) }
  const done = w.parsedFiles ? tn(w.parsedFiles, '{count} file read in them so far', '{count} files read in them so far', { count: num(w.parsedFiles) }) : t('not needed yet (small jobs are read inline)')
  const run = w.running ? tn(w.running, '{n} thread running', '{n} threads running') : t('idle')
  const graphs = w.graphs ? ' · ' + tn(w.graphs, '{count} code graph linked', '{count} code graphs linked', { count: num(w.graphs) }) : ''
  return { tone: 'ok', text: `${run} · ${done}${graphs}` }
}

export type ParserView = { tone: Tone; title: string; text: string; note?: string }

/** BL-070c: the "Reading declarations" row: built-in scanner or tree-sitter (null = server too old to say) */
export function parserView(s: CodeIndexResponse): ParserView | null {
  const p = s.parser
  if (!p) return null
  if (p.setting === 'scanner') return { tone: 'muted', title: t('Built-in scanner'), text: t('Fast and needs no extra files. To use tree-sitter grammars instead, set ODE_REPO_MAP_PARSER=tree-sitter and restart the app.') }
  if (p.active === 'scanner') return { tone: 'warn', title: t('Built-in scanner'), text: t('tree-sitter was turned on (ODE_REPO_MAP_PARSER) but isn’t available here ({why}), so the built-in scanner is used.', { why: p.reason ?? '?' }) }
  const title = p.version ? `tree-sitter ${p.version}` : 'tree-sitter' // a product name: same in every language
  const b = s.memory.build
  const text = t('Declarations are read from full syntax trees (turned on with ODE_REPO_MAP_PARSER).')
  if (!b) return { tone: 'ok', title, text }
  if (b.parser !== 'tree-sitter') return { tone: 'ok', title, text, note: t('The index in memory was built with the scanner; Rebuild index to read it with tree-sitter.') }
  const note = b.fallbacks
    ? tn(b.fallbacks, '{count} file used the scanner instead (syntax errors or no grammar).', '{count} files used the scanner instead (syntax errors or no grammar).', { count: num(b.fallbacks) })
    : t('Every file was read with tree-sitter.')
  return { tone: 'ok', title, text, note }
}

/** what a Clear did */
export function clearedNote(r: CodeIndexClearResponse, all: boolean): string {
  if (!r.files) return all ? t('The cache was already empty.') : t('Cleared from memory. Nothing was saved on disk for this folder.')
  return all
    ? tn(r.files, 'Cleared {n} cached folder ({size}). It rebuilds the next time it’s used.', 'Cleared {n} cached folders ({size}). Each one rebuilds the next time it’s used.', { size: formatBytes(r.bytes) })
    : t('Cleared this folder’s index ({size}). It rebuilds the next time the agent uses a code tool here.', { size: formatBytes(r.bytes) })
}

/** after a rebuild */
export function rebuiltNote(s: CodeIndexResponse): string {
  const b = s.memory.build
  return b ? tn(b.files, 'Rebuilt: {count} file in {ms}.', 'Rebuilt: {count} files in {ms}.', { count: num(b.files), ms: msText(b.ms) }) : t('Rebuilt.')
}
