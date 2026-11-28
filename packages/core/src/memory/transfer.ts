/**
 * BL-166: bring memories in from a file, and write them out as Markdown.
 *
 * Accepted input (auto-detected):
 *  - Ode Agent's own export (`{ exportedAt, memories: [...], candidates: [...] }`) or the raw `~/.ode/memory.json`
 *    — scope, project, pinned, tags and which kind of chat it is for (`space`) are kept; suggestions (`candidates`) are NOT imported (they were never accepted)
 *  - a JSON list of memories or of plain strings, or `{ memories: ["…", …] }`
 *  - plain text / Markdown: one memory per bullet (`- `, `* `, `1. `) or per line; headings, code fences, tables,
 *    HTML comments and blank lines are ignored. `#tag` words at the end of a line become tags; a `📌`/`(pinned)` mark pins it.
 *
 * Every text goes through the same checks as a memory typed by hand (length, secrets). Duplicates (same text and
 * scope, case-insensitive) are skipped, the 200-memory cap is respected, and nothing is written on a dry run.
 * The file is written once, atomically, at the end.
 *
 * BL-352e: a Ode Agent export (JSON `profile`, or the Markdown `## Your profile` block) also brings the profile document
 * back — merged into yours by default (`profile-transfer.ts`); `profile: 'replace' | 'skip'` changes that.
 *
 * BL-MODE-7: a memory kept to Assistant or Coding chats stays that way through a file: JSON carries `space`, Markdown puts
 * it under `## Assistant chats` / `## Coding chats` (zh 助手对话 / 编程对话 read too). Older files without it import as before.
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  loadMemoryFile,
  saveMemoryFile,
  validateMemoryText,
  MemoryError,
  MEMORY_MAX_COUNT,
  isMemorySpace,
  type MemoryItem,
  type MemoryScope,
  type MemorySpace,
} from './index'
import { importProfile, profileMarkdownSection, splitProfileMarkdown, type ProfileImportMode, type ProfileImportResult } from './profile-transfer'

/** biggest import accepted (characters) */
export const MEMORY_IMPORT_MAX_CHARS = 1_000_000

export type MemoryImportFormat = 'ode-agent' | 'json-list' | 'text'

export interface MemoryImportEntry {
  text: string
  scope?: MemoryScope
  project?: string
  /** BL-MODE-7: only Assistant / only Coding chats (kept only for a memory for every project) */
  space?: MemorySpace
  pinned?: boolean
  tags?: string[]
  createdAt?: string
  /** 1-based line (text) or index (JSON) in the source, for messages */
  at: number
}

export interface MemoryImportSkip {
  text: string
  at: number
  code: 'empty' | 'too-long' | 'secret' | 'no-folder' | 'full' | 'bad-entry'
  reason: string
}

export interface MemoryImportReport {
  format: MemoryImportFormat
  dryRun: boolean
  /** entries found in the input */
  found: number
  /** saved (or would be, on a dry run) */
  added: MemoryItem[]
  /** already remembered (or twice in the file) */
  duplicates: Array<{ text: string; at: number }>
  skipped: MemoryImportSkip[]
  /** suggestions in a Ode Agent export that were left out */
  candidatesIgnored: number
  /** memories saved after the import (or that would be) */
  total: number
  max: number
  /** BL-352e: only when the file carries a profile document */
  profile?: ProfileImportResult
}

export interface MemoryImportOptions {
  /** force every memory to this scope; `project` uses `cwd` */
  scope?: MemoryScope
  /** folder for `scope: 'project'` and for project memories without a usable folder */
  cwd?: string
  dryRun?: boolean
  now?: Date
  /** BL-352e: what to do with a profile in the file (default merge) */
  profile?: ProfileImportMode
}

export class MemoryImportError extends Error {
  constructor(
    message: string,
    readonly code: 'empty-input' | 'too-big' | 'bad-json' | 'nothing-found' | 'bad-scope',
  ) {
    super(message)
  }
}

const PIN_RE = /(?:^|\s)(?:📌|\((?:pinned|置顶)\)|\[(?:pinned|置顶)\])(?=\s|$)/iu

/** one Markdown/plain line → memory text, tags and pin mark; undefined for lines that aren't memories */
function textLine(raw: string): { text: string; tags?: string[]; pinned?: boolean } | undefined {
  let s = raw.trim()
  if (!s) return undefined
  if (/^#{1,6}\s/.test(s) || /^(?:---+|\*\*\*+|___+)$/.test(s) || /^\|/.test(s) || /^<!--.*-->$/.test(s) || /^>/.test(s)) return undefined
  const bullet = /^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/.exec(s)
  if (bullet) s = s.slice(bullet[0].length)
  // trailing meta our own Markdown export writes: "_(this project: /path)_" — drop it, scope comes from the section
  s = s.replace(/\s+_\((?:[^()]|\([^()]*\))*\)_\s*$/, '')
  let pinned = false
  if (PIN_RE.test(s)) {
    pinned = true
    s = s.replace(PIN_RE, ' ')
  }
  const tags: string[] = []
  // only a run of #tags at the END of the line counts (so "issue #12 in the middle" stays text)
  for (;;) {
    const m = /\s#([\p{L}\p{N}_-]{1,32})\s*$/u.exec(' ' + s)
    if (!m) break
    tags.unshift(m[1]!.toLowerCase())
    s = (' ' + s).slice(0, m.index).trim()
  }
  s = s.trim()
  if (!s) return undefined
  return { text: s, ...(tags.length ? { tags } : {}), ...(pinned ? { pinned } : {}) }
}

/** Markdown sections our export writes ("## Everywhere", "## Project: /path") set the scope of the bullets under them */
type Section = { scope: MemoryScope; project?: string; space?: MemorySpace }
function sectionScope(line: string): Section | undefined {
  const m = /^#{2,3}\s+(.+?)\s*$/.exec(line.trim())
  if (!m) return undefined
  const h = m[1]!
  if (/^(?:everywhere|all projects|所有项目|全部项目|所有地方)$/i.test(h)) return { scope: 'user' }
  // BL-MODE-7: what memoriesMarkdown writes for memories kept to one kind of chat
  if (/^(?:(?:only )?assistant chats|(?:仅|只在)?助手对话)$/i.test(h)) return { scope: 'user', space: 'assistant' }
  if (/^(?:(?:only )?coding chats|(?:仅|只在)?编程对话)$/i.test(h)) return { scope: 'user', space: 'coding' }
  const p = /^(?:project|this project|项目)\s*[:：]\s*(.+)$/i.exec(h)
  if (p) return { scope: 'project', project: p[1]!.replace(/^`|`$/g, '') }
  return undefined
}

function fromText(input: string): MemoryImportEntry[] {
  const out: MemoryImportEntry[] = []
  let fence = false
  let comment = false
  let section: Section | undefined
  input.split(/\r\n?|\n/).forEach((line, i) => {
    const t = line.trim()
    if (/^(?:```|~~~)/.test(t)) {
      fence = !fence
      return
    }
    if (fence) return
    if (comment) {
      if (t.includes('-->')) comment = false
      return
    }
    if (t.startsWith('<!--') && !t.includes('-->')) {
      comment = true
      return
    }
    const sec = sectionScope(t)
    if (sec) {
      section = sec
      return
    }
    // a "# Title" heading or other section heading resets nothing but is not a memory
    const r = textLine(line)
    if (!r) return
    out.push({ ...r, at: i + 1, ...(section ? { scope: section.scope, ...(section.project ? { project: section.project } : {}), ...(section.space ? { space: section.space } : {}) } : {}) })
  })
  return out
}

function fromJsonItem(x: unknown, at: number): MemoryImportEntry | MemoryImportSkip {
  if (typeof x === 'string') return { text: x, at }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { text: String(x), at, code: 'bad-entry', reason: 'not a memory (needs text)' }
  const o = x as Record<string, unknown>
  const text = typeof o.text === 'string' ? o.text : typeof o.memory === 'string' ? o.memory : typeof o.content === 'string' ? o.content : undefined
  if (text === undefined) return { text: JSON.stringify(x).slice(0, 80), at, code: 'bad-entry', reason: 'not a memory (needs text)' }
  const e: MemoryImportEntry = { text, at }
  if (o.scope === 'user' || o.scope === 'project') e.scope = o.scope
  if (typeof o.project === 'string') e.project = o.project
  if (isMemorySpace(o.space)) e.space = o.space
  if (o.pinned === true) e.pinned = true
  if (Array.isArray(o.tags)) e.tags = o.tags.filter((t): t is string => typeof t === 'string')
  if (typeof o.createdAt === 'string' && !Number.isNaN(Date.parse(o.createdAt))) e.createdAt = new Date(o.createdAt).toISOString()
  return e
}

const isSkip = (x: MemoryImportEntry | MemoryImportSkip): x is MemoryImportSkip => 'code' in x

/** Read an import file's text into entries (no checks against the saved memories yet). */
export function parseMemoryImport(input: string): { format: MemoryImportFormat; entries: MemoryImportEntry[]; bad: MemoryImportSkip[]; candidatesIgnored: number; profile?: string } {
  if (typeof input !== 'string' || !input.trim()) throw new MemoryImportError('The file is empty.', 'empty-input')
  if (input.length > MEMORY_IMPORT_MAX_CHARS) throw new MemoryImportError(`The file is too big to import (over ${MEMORY_IMPORT_MAX_CHARS.toLocaleString('en-US')} characters).`, 'too-big')
  const body = input.replace(/^\uFEFF/, '')
  const t = body.trim()
  if (t.startsWith('{') || t.startsWith('[')) {
    let raw: unknown
    try {
      raw = JSON.parse(t)
    } catch (e) {
      throw new MemoryImportError(`This looks like JSON but can't be read: ${(e as Error).message}`, 'bad-json')
    }
    const profile = !Array.isArray(raw) && typeof (raw as any)?.profile === 'string' && (raw as any).profile.trim() ? ((raw as any).profile as string).trim() : undefined
    const list = Array.isArray(raw) ? raw : ((raw as any)?.memories ?? (profile ? [] : undefined))
    if (!Array.isArray(list)) throw new MemoryImportError('No "memories" list in this JSON file.', 'nothing-found')
    const entries: MemoryImportEntry[] = []
    const bad: MemoryImportSkip[] = []
    list.forEach((x, i) => {
      const r = fromJsonItem(x, i + 1)
      if (isSkip(r)) bad.push(r)
      else entries.push(r)
    })
    const ours = !Array.isArray(raw) && list.some((x) => x && typeof x === 'object' && typeof (x as any).id === 'string' && typeof (x as any).scope === 'string')
    const cands = !Array.isArray(raw) && Array.isArray((raw as any)?.candidates) ? (raw as any).candidates.length : 0
    return { format: ours || cands || profile ? 'ode-agent' : 'json-list', entries, bad, candidatesIgnored: cands, ...(profile ? { profile } : {}) }
  }
  const md = splitProfileMarkdown(body)
  return { format: 'text', entries: fromText(md.rest), bad: [], candidatesIgnored: 0, ...(md.profile ? { profile: md.profile } : {}) }
}

const cleanTagList = (v: string[] | undefined) => {
  const out = [...new Set((v ?? []).map((x) => x.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-')).filter((x) => x && x.length <= 32))].slice(0, 8)
  return out.length ? out : undefined
}

/** Import memories from a file's text. On a dry run nothing is written; the report says what would happen. */
export function importMemories(home: string, input: string, o: MemoryImportOptions = {}): MemoryImportReport {
  if (o.scope !== undefined && o.scope !== 'user' && o.scope !== 'project') throw new MemoryImportError('scope must be "user" or "project"', 'bad-scope')
  const cwd = o.cwd && path.isAbsolute(o.cwd) ? path.resolve(o.cwd) : undefined
  if (o.scope === 'project' && !cwd) throw new MemoryImportError('Importing as project memories needs the project folder.', 'bad-scope')
  const parsed = parseMemoryImport(input)
  if (o.profile !== undefined && o.profile !== 'merge' && o.profile !== 'replace' && o.profile !== 'skip') throw new MemoryImportError('profile must be "merge", "replace" or "skip"', 'bad-scope')
  if (!parsed.entries.length && !parsed.bad.length && !parsed.profile) throw new MemoryImportError('No memories found in this file.', 'nothing-found')
  const now = o.now ?? new Date()
  const data = loadMemoryFile(home)
  const list = [...data.memories]
  const key = (scope: MemoryScope, project: string | undefined, text: string) => `${scope}\u0000${scope === 'project' ? path.resolve(project!) : ''}\u0000${text.toLowerCase()}`
  const seen = new Set(list.map((m) => key(m.scope, m.project, m.text)))
  const report: MemoryImportReport = { format: parsed.format, dryRun: !!o.dryRun, found: parsed.entries.length + parsed.bad.length, added: [], duplicates: [], skipped: [...parsed.bad], candidatesIgnored: parsed.candidatesIgnored, total: list.length, max: MEMORY_MAX_COUNT }
  for (const e of parsed.entries) {
    let text: string
    try {
      text = validateMemoryText(e.text)
    } catch (err) {
      const code = err instanceof MemoryError && (err.code === 'empty' || err.code === 'too-long' || err.code === 'secret') ? err.code : 'bad-entry'
      // never echo a secret back: show only its start
      const shown = code === 'secret' ? e.text.trim().slice(0, 12) + '…' : e.text.trim().slice(0, 120)
      report.skipped.push({ text: shown, at: e.at, code, reason: (err as Error).message })
      continue
    }
    let scope: MemoryScope = o.scope ?? e.scope ?? 'user'
    let project: string | undefined
    if (scope === 'project') {
      project = o.scope === 'project' ? cwd : e.project && path.isAbsolute(e.project) ? path.resolve(e.project) : cwd
      if (!project) {
        report.skipped.push({ text, at: e.at, code: 'no-folder', reason: 'A project memory without its folder (import with a folder, or as "everywhere").' })
        continue
      }
    }
    const k = key(scope, project, text)
    if (seen.has(k)) {
      report.duplicates.push({ text, at: e.at })
      continue
    }
    if (list.length >= MEMORY_MAX_COUNT) {
      report.skipped.push({ text, at: e.at, code: 'full', reason: `Memory is full (${MEMORY_MAX_COUNT} items).` })
      continue
    }
    seen.add(k)
    const tags = cleanTagList(e.tags)
    const item: MemoryItem = {
      id: 'mem_' + randomBytes(5).toString('hex'),
      text,
      scope,
      ...(project ? { project } : {}),
      // BL-MODE-7: still only Assistant / only Coding chats (a memory made project-wide by the import has none)
      ...(scope === 'user' && e.space ? { space: e.space } : {}),
      source: 'user',
      ...(tags ? { tags } : {}),
      ...(e.pinned ? { pinned: true } : {}),
      createdAt: e.createdAt ?? now.toISOString(),
      ...(e.createdAt ? { updatedAt: now.toISOString() } : {}),
    }
    list.push(item)
    report.added.push(item)
  }
  report.total = list.length
  if (!o.dryRun && report.added.length) saveMemoryFile(home, { ...loadMemoryFile(home), memories: list })
  if (parsed.profile) report.profile = importProfile(home, parsed.profile, { mode: o.profile ?? 'merge', dryRun: !!o.dryRun })
  return report
}

/**
 * Memories as Markdown: "Everywhere" first, then one section per project folder. Re-importable by `importMemories`.
 * BL-352e: `profile` (your profile document) goes first in its own `## Your profile` block.
 */
export function memoriesMarkdown(items: MemoryItem[], o: { title?: string; now?: Date; profile?: string } = {}): string {
  const line = (m: MemoryItem) => `- ${m.text.replace(/\s*\n\s*/g, ' ')}${m.pinned ? ' 📌' : ''}${m.tags?.length ? ' ' + m.tags.map((t) => '#' + t).join(' ') : ''}`
  const prof = profileMarkdownSection(o.profile ?? '')
  const out = [`# ${o.title ?? 'Ode Agent memories'}`, '', `<!-- exported ${(o.now ?? new Date()).toISOString()} · ${items.length} memories${prof ? ' + your profile' : ''} · import with: agent memory import <file> -->`]
  if (prof) out.push('', prof)
  const user = items.filter((m) => m.scope === 'user')
  // BL-MODE-7: memories kept to one kind of chat get their own section, so an import keeps them there
  const spaced = (s?: MemorySpace) => user.filter((m) => (isMemorySpace(m.space) ? m.space : undefined) === s)
  for (const [title, s] of [['Everywhere', undefined], ['Assistant chats', 'assistant'], ['Coding chats', 'coding']] as const) {
    const list = spaced(s)
    if (list.length) out.push('', `## ${title}`, '', ...list.map(line))
  }
  const projects = [...new Set(items.filter((m) => m.scope === 'project' && m.project).map((m) => m.project!))].sort()
  for (const p of projects) out.push('', `## Project: ${p}`, '', ...items.filter((m) => m.project === p && m.scope === 'project').map(line))
  return out.join('\n') + '\n'
}
