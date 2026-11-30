/**
 * share learned lessons — export them to a file and bring them in on another computer (or from a teammate).
 *
 * Export (`exportExperience`): `{ format: 'ode-agent-experience', version: 1, exportedAt, lessons: [...] }`. Each lesson
 * keeps kind, title, text, skill name, place (everywhere / a project folder), status and how many successful runs it
 * had. Evidence notes, session ids and use counts stay private and are never exported. By default only active lessons
 * (proven and approved) go out; `statuses` can add candidates and retired ones.
 *
 * Import (`importExperience`): accepts our export, the raw `~/.ode/experience.json`, or a JSON list of
 * `{ title, text, kind?, scope?, skillName? }`. Every lesson goes through the same checks as one the agent proposes
 * (length, secrets). An imported lesson never goes straight into the prompt: it arrives as a candidate (marked
 * `imported` with its runs there) and is "ready to approve" when it had enough runs where it came from. Lessons this
 * store already has (similar words, same place) are skipped, and so are ones the user deleted before (tombstones).
 * Project lessons keep their folder when it exists on this computer; `into` puts them all in one folder instead.
 * The store is written once, at the end; nothing is written on a dry run.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  EXPERIENCE_MAX_ITEMS,
  EXPERIENCE_MIN_RUNS,
  ExperienceError,
  experienceFor,
  experienceRuns,
  isExperienceKind,
  loadExperience,
  promoteExperience,
  saveExperienceData,
  similarExperience,
  tombstoneFor,
  validateProposal,
  type ExperienceItem,
  type ExperienceKind,
  type ExperienceScope,
  type ExperienceStatus,
} from './index'

export const EXPERIENCE_EXPORT_FORMAT = 'ode-agent-experience'
/** biggest import accepted (characters) */
export const EXPERIENCE_IMPORT_MAX_CHARS = 2_000_000

export interface ExperienceExportLesson {
  kind: ExperienceKind
  title: string
  text: string
  skillName?: string
  /** role / tool name for kinds "role" and "tool-note" */
  target?: string
  scope: ExperienceScope
  /** absolute folder of a project lesson on the computer it came from */
  project?: string
  status: ExperienceStatus
  /** distinct successful runs it had (plus the runs it brought along when it was itself imported) */
  runs: number
  createdAt: string
  promotedAt?: string
}

export interface ExperienceExport {
  format: typeof EXPERIENCE_EXPORT_FORMAT
  version: 1
  exportedAt: string
  lessons: ExperienceExportLesson[]
}

export interface ExperienceExportOptions {
  /** only lessons that apply in this folder (everywhere + this folder's) */
  cwd?: string
  /** which statuses go out (default: active only) */
  statuses?: ExperienceStatus[]
  now?: Date
}

const runsOf = (i: ExperienceItem) => Math.max(experienceRuns(i), i.imported?.runs ?? 0)

export function exportExperience(home: string, o: ExperienceExportOptions = {}): ExperienceExport {
  const d = loadExperience(home)
  const statuses = new Set<ExperienceStatus>(o.statuses?.length ? o.statuses : ['active'])
  const items = (o.cwd ? experienceFor(home, o.cwd, d) : d.items).filter((i) => statuses.has(i.status))
  return {
    format: EXPERIENCE_EXPORT_FORMAT,
    version: 1,
    exportedAt: (o.now ?? new Date()).toISOString(),
    lessons: items.map((i) => ({
      kind: i.kind,
      title: i.title,
      text: i.text,
      ...(i.skillName ? { skillName: i.skillName } : {}),
      ...(i.target ? { target: i.target } : {}),
      scope: i.scope,
      ...(i.scope === 'project' && i.project ? { project: i.project } : {}),
      status: i.status,
      runs: runsOf(i),
      createdAt: i.createdAt,
      ...(i.promotedAt ? { promotedAt: i.promotedAt } : {}),
    })),
  }
}

/** how many lessons of each status an export would hold (for "Export 3 active lessons" lines and the app's choices) */
export function experienceExportCounts(home: string, cwd?: string): Record<ExperienceStatus, number> {
  const d = loadExperience(home)
  const out: Record<ExperienceStatus, number> = { active: 0, candidate: 0, retired: 0 }
  for (const i of cwd ? experienceFor(home, cwd, d) : d.items) out[i.status]++
  return out
}

export type ExperienceImportFormat = 'ode-agent' | 'store' | 'json-list'

export interface ExperienceImportSkip {
  title: string
  /** 1-based position in the file */
  at: number
  code: 'bad-entry' | 'empty' | 'too-long' | 'secret' | 'have' | 'deleted' | 'no-folder' | 'full'
  reason: string
  /** 'have': the lesson already here; 'deleted': the tombstone's id (restore brings that one back) */
  id?: string
}

export interface ExperienceImportReport {
  format: ExperienceImportFormat
  dryRun: boolean
  found: number
  /** saved as candidates (or would be, on a dry run) */
  added: ExperienceItem[]
  /** of `added`, how many are ready to approve (enough runs where they came from) */
  ready: number
  skipped: ExperienceImportSkip[]
  /** lessons in the store after the import (or that would be) */
  total: number
  max: number
}

export interface ExperienceImportOptions {
  /** folder for project lessons without one (a plain list); without it they are skipped */
  cwd?: string
  /** put every project lesson in this folder (default: keep the folder when it exists here, else skip it) */
  into?: string
  dryRun?: boolean
  now?: Date
}

export class ExperienceImportError extends Error {
  constructor(
    message: string,
    readonly code: 'empty-input' | 'too-big' | 'bad-json' | 'nothing-found',
  ) {
    super(message)
  }
}

interface RawLesson {
  kind?: unknown
  title?: unknown
  text?: unknown
  skillName?: unknown
  target?: unknown
  scope?: unknown
  project?: unknown
  status?: unknown
  runs?: unknown
  evidence?: unknown
  imported?: unknown
}

/** Read an export / store file / plain list. Throws ExperienceImportError. */
export function parseExperienceImport(input: string | unknown): { format: ExperienceImportFormat; lessons: RawLesson[] } {
  let raw: unknown = input
  if (typeof input === 'string') {
    if (!input.trim()) throw new ExperienceImportError('The file is empty.', 'empty-input')
    if (input.length > EXPERIENCE_IMPORT_MAX_CHARS) throw new ExperienceImportError('The file is too big to import.', 'too-big')
    try {
      raw = JSON.parse(input.replace(/^\uFEFF/, ''))
    } catch {
      throw new ExperienceImportError('This is not a lesson export: it is not valid JSON.', 'bad-json')
    }
  }
  let format: ExperienceImportFormat
  let list: unknown
  if (Array.isArray(raw)) {
    format = 'json-list'
    list = raw
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { lessons?: unknown }).lessons)) {
    format = 'ode-agent'
    list = (raw as { lessons: unknown[] }).lessons
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    format = 'store'
    list = (raw as { items: unknown[] }).items
  } else throw new ExperienceImportError('No lessons found: expected an Open Ode Agent lesson export, an experience.json, or a JSON list of { title, text }.', 'nothing-found')
  const lessons = (list as unknown[]).map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as RawLesson) : ({} as RawLesson)))
  if (!lessons.length) throw new ExperienceImportError('No lessons found in the file.', 'nothing-found')
  return { format, lessons }
}

const STATUSES: ExperienceStatus[] = ['candidate', 'active', 'retired']
const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * Bring lessons in (see the file comment). Throws ExperienceImportError for a file that can't be read at all;
 * single bad lessons are reported in `skipped`.
 */
export function importExperience(home: string, input: string | unknown, o: ExperienceImportOptions): ExperienceImportReport {
  const { format, lessons } = parseExperienceImport(input)
  const d = loadExperience(home)
  const at = (o.now ?? new Date()).toISOString()
  const added: ExperienceItem[] = []
  const skipped: ExperienceImportSkip[] = []
  lessons.forEach((l, k) => {
    const pos = k + 1
    const title = typeof l.title === 'string' ? l.title : ''
    const skip = (code: ExperienceImportSkip['code'], reason: string, id?: string) => skipped.push({ title: title.trim().slice(0, 100) || `#${pos}`, at: pos, code, reason, ...(id ? { id } : {}) })
    if (typeof l.text !== 'string' || (l.kind !== undefined && !isExperienceKind(l.kind)) || (l.scope !== undefined && l.scope !== 'user' && l.scope !== 'project'))
      return skip('bad-entry', 'Not a lesson (needs a title and text; kind "rule", "skill", "role" or "tool-note"; scope "user" or "project").')
    let p: ReturnType<typeof validateProposal>
    try {
      p = validateProposal({ kind: (l.kind as ExperienceKind) ?? 'rule', title, text: l.text, ...(typeof l.skillName === 'string' ? { skillName: l.skillName } : {}), ...(typeof l.target === 'string' ? { target: l.target } : {}), scope: (l.scope as ExperienceScope) ?? 'project' })
    } catch (e) {
      const code = e instanceof ExperienceError && (e.code === 'empty' || e.code === 'too-long' || e.code === 'secret') ? e.code : 'bad-entry'
      return skip(code, (e as Error).message)
    }
    let project: string | undefined
    if (p.scope === 'project') {
      const from = typeof l.project === 'string' && path.isAbsolute(l.project) ? l.project : undefined
      if (o.into) project = path.resolve(o.into)
      else if (from && isDir(from)) project = path.resolve(from)
      else if (!from && o.cwd) project = path.resolve(o.cwd)
      else if (!from) return skip('no-folder', 'It is a project lesson without a folder; choose a folder to put it in.')
      else return skip('no-folder', `Its project folder (${from}) is not on this computer; choose a folder to put it in.`)
    }
    const where = { scope: p.scope, ...(project ? { project } : {}) }
    const grave = tombstoneFor(d, { ...p, ...where })
    if (grave) return skip('deleted', 'You deleted a similar lesson before.', grave.id)
    const have = similarExperience(d, { ...p, ...where })
    if (have) return skip('have', 'Already here.', have.id)
    if (d.items.length >= EXPERIENCE_MAX_ITEMS) return skip('full', `Experience is full (${EXPERIENCE_MAX_ITEMS} lessons).`)
    const theirRuns = Math.max(
      0,
      Math.min(1000, Math.floor(Number(l.runs) || 0)),
      Array.isArray(l.evidence) ? new Set((l.evidence as Array<{ sessionId?: unknown }>).map((e) => e?.sessionId).filter((s) => typeof s === 'string')).size : 0,
    )
    const theirStatus = STATUSES.includes(l.status as ExperienceStatus) ? (l.status as ExperienceStatus) : 'candidate'
    const item: ExperienceItem = {
      id: 'exp_' + randomBytes(4).toString('hex'),
      kind: p.kind,
      title: p.title,
      text: p.text,
      ...(p.skillName ? { skillName: p.skillName } : {}),
      ...(p.target ? { target: p.target } : {}),
      ...where,
      status: 'candidate',
      evidence: [],
      createdAt: at,
      updatedAt: at,
      uses: { count: 0, sessions: [] },
      history: [{ at, action: 'imported', by: 'user' }],
      imported: { at, runs: theirRuns, status: theirStatus },
    }
    d.items.push(item)
    added.push(item)
  })
  if (added.length && !o.dryRun) saveExperienceData(home, d)
  return {
    format,
    dryRun: !!o.dryRun,
    found: lessons.length,
    added,
    ready: added.filter((i) => (i.imported?.runs ?? 0) >= EXPERIENCE_MIN_RUNS).length,
    skipped,
    total: d.items.length,
    max: EXPERIENCE_MAX_ITEMS,
  }
}

/**
 * approve the imported lessons that were ready (`--approve` / the app's "Use them now"): each goes through the
 * normal promote (a skill gets its SKILL.md, a name clash is reported). Returns what was approved and what wasn't.
 */
export function approveImportedExperience(home: string, items: ExperienceItem[], o: { now?: Date } = {}): { approved: ExperienceItem[]; failed: Array<{ id: string; title: string; reason: string }> } {
  const approved: ExperienceItem[] = []
  const failed: Array<{ id: string; title: string; reason: string }> = []
  for (const i of items) {
    if ((i.imported?.runs ?? 0) < EXPERIENCE_MIN_RUNS) continue
    try {
      approved.push(promoteExperience(home, i.id, o.now ? { now: o.now } : {}))
    } catch (e) {
      failed.push({ id: i.id, title: i.title, reason: (e as Error).message })
    }
  }
  return { approved, failed }
}
