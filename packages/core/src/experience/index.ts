/**
 * experience store — lessons the agent learns from its own successful runs (self-evolution, evidence-gated).
 *
 * Flow:
 * 1. During a turn the agent may call `ProposeExperience` with a reusable rule ("run tests with `pnpm test -- --run`
 *    here") or a small skill (name + description + steps). The proposal is only *staged* in the session.
 * 2. When the turn ends successfully (the model stopped on its own, no error), each staged proposal becomes evidence:
 *    a candidate is created or, when a similar one exists (same kind/scope, similar words), that one gets one more run.
 *    Evidence counts distinct sessions, so one chat can never vouch for a lesson twice.
 * 3. A candidate with ≥ 2 distinct successful runs is `ready`. Only the user promotes it (CLI / API / app); the
 *    agent can't. An active rule goes into the system prompt as `[exp_…]` with its run count; an active skill is
 *    written as a SKILL.md (marked with its id) and found by the normal skill discovery.
 * 4. Attribution: every prompt that carries an active experience records the session in its `uses`; the prompt line
 *    shows its id so answers can name what shaped them.
 * 5. Every change is in the item's history; `rollbackExperience` undoes the last one (promotion → candidate, edit →
 *    previous text, retire → active). Delete leaves a tombstone (signature + snapshot): the same lesson is never
 *    proposed again unless the user restores it.
 *
 * Storage: `~/.ode/experience.json` (0600, atomic). Text is checked by the memory secret filter.
 */
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { memorySecretReason } from '../memory'
import { defineTool, type AgentTool } from '../tools/types'
import { experienceRetiredWhy, retiredExperiencePrompt, type ExperienceRetiredWhy } from './harm'
import { readSettingsText, writeSettingsJson, writeTextAtomic } from '../settings-text'
import { keepUnreadableJson, readDataJson } from '../data-file-keep'
import { sealText } from '../enterprise/at-rest'

export const PROPOSE_EXPERIENCE_TOOL = 'ProposeExperience'
/** distinct successful runs a candidate needs before the user can promote it */
export const EXPERIENCE_MIN_RUNS = 2
export const EXPERIENCE_MAX_ITEMS = 300
export const EXPERIENCE_MAX_TOMBSTONES = 500
export const EXPERIENCE_TITLE_MAX = 100
export const EXPERIENCE_RULE_MAX = 600
export const EXPERIENCE_SKILL_MAX = 4000
/** active rules shown in one system prompt (most used / newest first beyond this) */
export const EXPERIENCE_PROMPT_LIMIT = 30
/** proposals one session may stage per turn */
export const EXPERIENCE_STAGE_LIMIT = 3
/** words-in-common ratio above which two lessons count as the same one */
export const EXPERIENCE_SIMILAR = 0.7

/**
 * rule = one instruction; skill = a small procedure saved as SKILL.md; role = guidance for one sub-agent role
 * (`target` = the role name), passed along when the agent delegates to it; tool-note = how to use one tool well
 * here (`target` = the tool name).
 */
export type ExperienceKind = 'rule' | 'skill' | 'role' | 'tool-note'
export const EXPERIENCE_KINDS: readonly ExperienceKind[] = ['rule', 'skill', 'role', 'tool-note']
export const isExperienceKind = (k: unknown): k is ExperienceKind => (EXPERIENCE_KINDS as readonly unknown[]).includes(k)
/** kinds that go into the system prompt as text (skills are SKILL.md files instead) */
export const PROMPT_KINDS: readonly ExperienceKind[] = ['rule', 'role', 'tool-note']
export const EXPERIENCE_ROLE_MAX = 1200
export const EXPERIENCE_TOOL_NOTE_MAX = 600
/** a role or tool name: letters, digits, `_ . : -`, at most 64 */
export const EXPERIENCE_TARGET_RE = /^[A-Za-z][\w.:-]{0,63}$/
export type ExperienceScope = 'user' | 'project'
export type ExperienceStatus = 'candidate' | 'active' | 'retired'
export type ExperienceAction = 'proposed' | 'evidence' | 'promoted' | 'edited' | 'retired' | 'reactivated' | 'rolled-back' | 'restored' | 'imported'

export interface ExperienceEvidence {
  sessionId: string
  at: string
  /** what the run was about (the agent's one-line note), optional */
  note?: string
  /** this evidence came from a `/refine` review the user asked for */
  via?: 'refine'
}

export interface ExperienceSnapshot {
  title: string
  text: string
  status: ExperienceStatus
  skillName?: string
  skillFile?: string
}

export interface ExperienceHistoryEntry {
  at: string
  action: ExperienceAction
  by: 'agent' | 'user'
  /** state before this change (what rollback brings back) */
  prev?: ExperienceSnapshot
  sessionId?: string
  /** for 'rolled-back': index of the history entry it undid */
  undoes?: number
  /** 'retired' — why (the user's words, or the automatic note) */
  reason?: string
  /** 'retired' by the harm check: chats since it became active that ended badly / well */
  auto?: { failed: number; ok: number }
}

/** how one chat that had this lesson in its prompt ended (the latest turn there counts) */
export interface ExperienceOutcome {
  sessionId: string
  at: string
  ok: boolean
  /** why it ended badly: stuck repeating a tool call, or out of steps */
  reason?: 'loop' | 'max_steps'
}

export interface ExperienceItem {
  id: string
  kind: ExperienceKind
  /** short name of the lesson */
  title: string
  /** rule: the instruction; skill: the SKILL.md body (steps) */
  text: string
  /** skill name (kebab-case) for kind "skill" */
  skillName?: string
  /** role name (kind "role") or tool name (kind "tool-note") */
  target?: string
  /** where the proposal came from: the agent during a turn (default) or a `/refine` review the user asked for */
  origin?: 'agent' | 'refine'
  scope: ExperienceScope
  /** absolute folder for project lessons */
  project?: string
  status: ExperienceStatus
  evidence: ExperienceEvidence[]
  createdAt: string
  updatedAt: string
  promotedAt?: string
  /** SKILL.md written when an active skill was promoted */
  skillFile?: string
  /** sha1 of what we wrote, so we only ever remove our own unchanged file */
  skillHash?: string
  /** attribution: prompts this experience was injected into */
  uses: { count: number; sessions: string[]; lastAt?: string }
  history: ExperienceHistoryEntry[]
  /**
   * brought in from an export (another computer or person). `runs` = successful runs it had there, `status`
   * = what it was there. An imported lesson starts as a candidate; it is ready to approve when it had enough runs there.
   */
  imported?: { at: string; runs: number; status: ExperienceStatus }
  /** chats that used it (active rule in the prompt) and how they ended; one per chat, newest 50 */
  outcomes?: ExperienceOutcome[]
}

export interface ExperienceTombstone {
  id: string
  kind: ExperienceKind
  title: string
  signature: string
  scope: ExperienceScope
  project?: string
  deletedAt: string
  /** the item as it was, for restore */
  item: ExperienceItem
  /** why it was deleted (the user's words, or the retire reason it had); rules with one are named in the prompt */
  reason?: string
  /** whose words `reason` is ('agent' = carried over from an automatic retire) */
  reasonBy?: 'agent' | 'user'
}

export interface ExperienceData {
  items: ExperienceItem[]
  tombstones: ExperienceTombstone[]
}

export class ExperienceError extends Error {
  constructor(
    message: string,
    readonly code: 'empty' | 'too-long' | 'secret' | 'full' | 'not-found' | 'not-ready' | 'bad-input' | 'tombstoned' | 'conflict' | 'nothing-to-undo',
  ) {
    super(message)
  }
}

export const experienceFile = (home = os.homedir()) => path.join(home, '.ode', 'experience.json')

const STOP = new Set('a an the and or of to in on for with is are be use run when this that it its by as at from not do does you your we our should always never'.split(' '))
const words = (s: string) => new Set(s.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}_./-]+/u).filter((w) => w && !STOP.has(w)))
/** order-free fingerprint of a lesson's words (dedupe + tombstones) */
export function experienceSignature(kind: ExperienceKind, title: string, text: string): string {
  return `${kind}:` + [...words(`${title} ${text}`)].sort().join(' ')
}
function similarity(a: string, b: string): number {
  const wa = new Set(a.slice(a.indexOf(':') + 1).split(' ').filter(Boolean))
  const wb = new Set(b.slice(b.indexOf(':') + 1).split(' ').filter(Boolean))
  if (!wa.size || !wb.size) return a === b ? 1 : 0
  let both = 0
  for (const w of wa) if (wb.has(w)) both++
  return both / (wa.size + wb.size - both)
}
const sigOf = (i: Pick<ExperienceItem, 'kind' | 'title' | 'text'>) => experienceSignature(i.kind, i.title, i.text)

/** the stored lesson that counts as the same one as `p` (same kind and place, similar words, or the same skill name) */
export function similarExperience(d: ExperienceData, p: { kind: ExperienceKind; title: string; text: string; skillName?: string; scope: ExperienceScope; project?: string }): ExperienceItem | undefined {
  const sig = experienceSignature(p.kind, p.title, p.text)
  return d.items.find((i) => i.kind === p.kind && sameWhere(i, p) && ((p.kind === 'skill' && !!p.skillName && i.skillName === p.skillName) || (i.title === p.title && i.text === p.text) || similarity(sigOf(i), sig) >= EXPERIENCE_SIMILAR))
}

const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
const runs = (i: ExperienceItem) => new Set(i.evidence.map((e) => e.sessionId)).size
export const experienceRuns = runs
/** a candidate the user may approve: enough runs here, or enough runs where it was exported from */
export const experienceReady = (i: ExperienceItem) => i.status === 'candidate' && (runs(i) >= EXPERIENCE_MIN_RUNS || (i.imported?.runs ?? 0) >= EXPERIENCE_MIN_RUNS)

function isItem(x: any): x is ExperienceItem {
  return !!x && typeof x === 'object' && typeof x.id === 'string' && isExperienceKind(x.kind) && typeof x.title === 'string' && typeof x.text === 'string' && (x.scope === 'user' || x.scope === 'project') && ['candidate', 'active', 'retired'].includes(x.status) && Array.isArray(x.evidence)
}

export function loadExperience(home = os.homedir()): ExperienceData {
  try {
    const raw = readDataJson(experienceFile(home))
    const items = (Array.isArray(raw?.items) ? raw.items : []).filter(isItem).map((i: ExperienceItem) => ({ ...i, uses: i.uses && typeof i.uses === 'object' ? { count: Number(i.uses.count) || 0, sessions: Array.isArray(i.uses.sessions) ? i.uses.sessions : [], ...(i.uses.lastAt ? { lastAt: i.uses.lastAt } : {}) } : { count: 0, sessions: [] }, history: Array.isArray(i.history) ? i.history : [] }))
    const tombstones = (Array.isArray(raw?.tombstones) ? raw.tombstones : [])
      .filter((t: any) => t && typeof t.signature === 'string' && typeof t.id === 'string' && isItem(t.item))
      .map((t: ExperienceTombstone) => {
        if (typeof t.reason === 'string' && t.reason) return { ...t, reasonBy: t.reasonBy === 'agent' ? 'agent' : 'user' }
        const { reason: _r, reasonBy: _b, ...rest } = t
        return rest
      })
    return { items, tombstones }
  } catch {
    return { items: [], tombstones: [] }
  }
}

/** @internal write the whole store (atomic, 0600); used by the import in ./transfer */
export function saveExperienceData(home: string, d: ExperienceData) {
  save(home, d)
}

function save(home: string, d: ExperienceData) {
  const file = experienceFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  keepUnreadableJson(file)
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  fs.writeFileSync(tmp, sealText(JSON.stringify({ version: 1, items: d.items, tombstones: d.tombstones.slice(-EXPERIENCE_MAX_TOMBSTONES) }, null, 2)) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

const inProject = (project: string, cwd: string) => {
  const p = path.resolve(project)
  const c = path.resolve(cwd)
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}
const sameWhere = (a: { scope: ExperienceScope; project?: string }, b: { scope: ExperienceScope; project?: string }) =>
  a.scope === b.scope && (a.scope === 'user' || (!!a.project && !!b.project && path.resolve(a.project) === path.resolve(b.project)))

/** Lessons that apply in `cwd` (user-wide + this folder's), any status. */
export function experienceFor(home: string, cwd: string, d = loadExperience(home)): ExperienceItem[] {
  return d.items.filter((i) => i.scope === 'user' || (i.project && inProject(i.project, cwd)))
}

export interface ExperienceProposal {
  kind: ExperienceKind
  title: string
  text: string
  /** kind "skill": kebab-case name (made from the title when missing) */
  skillName?: string
  /** kind "role": the sub-agent role; kind "tool-note": the tool */
  target?: string
  scope?: ExperienceScope
  note?: string
  /** set by `/refine` (shown on the candidate card) */
  origin?: 'agent' | 'refine'
}

const kebab = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
/** letters that kebab-case drops (Chinese, Cyrillic, ß…): the name then needs a tag that tells such titles apart */
const dropsLetters = (s: string) => /\p{L}/u.test(s.normalize('NFKD').replace(/[a-z]/gi, ''))
const nameTag = (s: string) => createHash('sha256').update(s.normalize('NFKC').replace(/\s+/g, ' ').trim()).digest('hex')

/**
 * the kebab-case name (and folder) of a skill: from `skillName` when it has Latin letters or digits, else
 * from the title. A title in another script (e.g. all Chinese) would lose its words, so it gets a short tag from
 * the title: "发布前检查" → "skill-1a2b3c4d", "用 pnpm 跑测试" → "pnpm-1a2b3c" (same title, same name; different
 * titles, different names, so two Chinese skills never merge into one).
 */
export function experienceSkillName(title: string, skillName?: string): string {
  for (const src of [skillName ?? '', title]) {
    const base = kebab(src)
    if (!base) continue
    return dropsLetters(src) ? `${base.slice(0, 40).replace(/-+$/, '')}-${nameTag(src).slice(0, 6)}` : base
  }
  return `skill-${nameTag(title || skillName || 'skill').slice(0, 8)}`
}

/** Check a proposal; throws ExperienceError. */
export function validateProposal(p: ExperienceProposal): Required<Pick<ExperienceProposal, 'kind' | 'title' | 'text' | 'scope'>> & { skillName?: string; target?: string; note?: string } {
  if (!isExperienceKind(p.kind)) throw new ExperienceError('kind must be "rule", "skill", "role" or "tool-note"', 'bad-input')
  const title = clean(String(p.title ?? '')).replace(/\s+/g, ' ')
  const text = clean(String(p.text ?? ''))
  if (!title || !text) throw new ExperienceError('A lesson needs a title and text.', 'empty')
  if (title.length > EXPERIENCE_TITLE_MAX) throw new ExperienceError(`The title can be at most ${EXPERIENCE_TITLE_MAX} characters.`, 'too-long')
  const max = p.kind === 'rule' ? EXPERIENCE_RULE_MAX : p.kind === 'role' ? EXPERIENCE_ROLE_MAX : p.kind === 'tool-note' ? EXPERIENCE_TOOL_NOTE_MAX : EXPERIENCE_SKILL_MAX
  if (text.length > max) throw new ExperienceError(`A ${p.kind} can be at most ${max} characters (this one has ${text.length}).`, 'too-long')
  const secret = memorySecretReason(`${title}\n${text}`)
  if (secret) throw new ExperienceError(`Not kept: ${secret}. Experience never stores secrets.`, 'secret')
  const scope = p.scope ?? 'project'
  if (scope !== 'user' && scope !== 'project') throw new ExperienceError('scope must be "user" or "project"', 'bad-input')
  let skillName: string | undefined
  if (p.kind === 'skill') {
    skillName = experienceSkillName(title, p.skillName ? String(p.skillName) : undefined)
  }
  let target: string | undefined
  if (p.kind === 'role' || p.kind === 'tool-note') {
    target = String(p.target ?? '').trim()
    if (!target) throw new ExperienceError(`A ${p.kind} lesson needs a target (${p.kind === 'role' ? 'the sub-agent role' : 'the tool name'}).`, 'empty')
    if (!EXPERIENCE_TARGET_RE.test(target)) throw new ExperienceError('target must be a role or tool name (letters, digits, _ . : -; at most 64).', 'bad-input')
  }
  const note = p.note ? clean(String(p.note)).replace(/\s+/g, ' ').slice(0, 200) : undefined
  return { kind: p.kind, title, text, scope, ...(skillName ? { skillName } : {}), ...(target ? { target } : {}), ...(note ? { note } : {}) }
}

/** The tombstone that blocks this lesson, if the user deleted a similar one before. */
export function tombstoneFor(d: ExperienceData, p: { kind: ExperienceKind; title: string; text: string; scope: ExperienceScope; project?: string }): ExperienceTombstone | undefined {
  const sig = experienceSignature(p.kind, p.title, p.text)
  return d.tombstones.find((t) => t.kind === p.kind && sameWhere(t, p) && (t.signature === sig || similarity(t.signature, sig) >= EXPERIENCE_SIMILAR))
}

export interface RecordResult {
  item: ExperienceItem
  /** a new candidate (false = one more run for an existing lesson) */
  created: boolean
  /** this session had already vouched for it (no new run counted) */
  repeat: boolean
}

/**
 * A run succeeded: turn each of its proposals into evidence. Similar lessons merge; tombstoned ones are skipped.
 * Returns what changed (skipped proposals are left out).
 */
export function recordSuccessfulRun(home: string, run: { sessionId: string; cwd: string; proposals: ExperienceProposal[]; now?: Date }): RecordResult[] {
  if (!run.proposals.length) return []
  const d = loadExperience(home)
  const at = (run.now ?? new Date()).toISOString()
  const out: RecordResult[] = []
  for (const raw of run.proposals) {
    let p: ReturnType<typeof validateProposal>
    try {
      p = validateProposal(raw)
    } catch {
      continue
    }
    const where = { scope: p.scope, ...(p.scope === 'project' ? { project: path.resolve(run.cwd) } : {}) }
    if (tombstoneFor(d, { ...p, ...where })) continue
    const sig = experienceSignature(p.kind, p.title, p.text)
    let best: ExperienceItem | undefined
    let bestScore = 0
    for (const i of d.items) {
      if (i.kind !== p.kind || !sameWhere(i, where) || (i.target ?? '') !== (p.target ?? '')) continue
      if (p.kind === 'skill' && i.skillName === p.skillName) {
        best = i
        bestScore = 1
        break
      }
      const s = similarity(sigOf(i), sig)
      if (s > bestScore) {
        best = i
        bestScore = s
      }
    }
    const origin = raw.origin === 'refine' ? ('refine' as const) : undefined
    const ev: ExperienceEvidence = { sessionId: run.sessionId, at, ...(p.note ? { note: p.note } : {}), ...(origin ? { via: origin } : {}) }
    if (best && bestScore >= EXPERIENCE_SIMILAR) {
      const repeat = best.evidence.some((e) => e.sessionId === run.sessionId)
      if (!repeat) {
        best.evidence.push(ev)
        best.evidence = best.evidence.slice(-50)
        best.updatedAt = at
        best.history.push({ at, action: 'evidence', by: 'agent', sessionId: run.sessionId })
      }
      out.push({ item: best, created: false, repeat })
      continue
    }
    if (d.items.length >= EXPERIENCE_MAX_ITEMS) continue
    const item: ExperienceItem = {
      id: 'exp_' + randomBytes(4).toString('hex'),
      kind: p.kind,
      title: p.title,
      text: p.text,
      ...(p.skillName ? { skillName: p.skillName } : {}),
      ...(p.target ? { target: p.target } : {}),
      ...(origin ? { origin } : {}),
      ...where,
      status: 'candidate',
      evidence: [ev],
      createdAt: at,
      updatedAt: at,
      uses: { count: 0, sessions: [] },
      history: [{ at, action: 'proposed', by: 'agent', sessionId: run.sessionId }],
    }
    d.items.push(item)
    out.push({ item, created: true, repeat: false })
  }
  if (out.some((r) => !r.repeat)) save(home, d)
  return out
}

function mutate<T>(home: string, id: string, fn: (i: ExperienceItem, d: ExperienceData, at: string) => T, now = new Date()): T {
  const d = loadExperience(home)
  const i = d.items.find((x) => x.id === id)
  if (!i) throw new ExperienceError('No such experience.', 'not-found')
  const r = fn(i, d, now.toISOString())
  save(home, d)
  return r
}

const snap = (i: ExperienceItem): ExperienceSnapshot => ({ title: i.title, text: i.text, status: i.status, ...(i.skillName ? { skillName: i.skillName } : {}), ...(i.skillFile ? { skillFile: i.skillFile } : {}) })
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')

/** Where an active skill's SKILL.md goes. */
export function experienceSkillDir(i: Pick<ExperienceItem, 'scope' | 'project' | 'skillName'>, home: string): string {
  const base = i.scope === 'project' && i.project ? path.join(i.project, '.ode', 'skills') : path.join(home, '.ode', 'skills')
  return path.join(base, i.skillName!)
}

export function experienceSkillMarkdown(i: ExperienceItem): string {
  const desc = i.title.replace(/[\r\n]+/g, ' ').replace(/"/g, "'")
  return `---\nname: ${i.skillName}\ndescription: "${desc}"\n---\n<!-- agent-experience: ${i.id} (learned from ${runs(i)} successful runs; manage it in Settings → Experience) -->\n\n${i.text}\n`
}

function writeSkill(i: ExperienceItem, home: string) {
  const dir = experienceSkillDir(i, home)
  const file = path.join(dir, 'SKILL.md')
  if (fs.existsSync(file)) {
    const cur = fs.readFileSync(file, 'utf8')
    if (!cur.includes(`agent-experience: ${i.id}`)) throw new ExperienceError(`A skill named "${i.skillName}" already exists (${file}); rename this one first.`, 'conflict')
  }
  const body = experienceSkillMarkdown(i)
  writeTextAtomic(file, body)
  i.skillFile = file
  i.skillHash = sha1(body)
}

/** Remove the SKILL.md we wrote, only when it is still exactly ours. Returns false when it was kept. */
function removeSkill(i: ExperienceItem): boolean {
  if (!i.skillFile) return true
  try {
    const cur = fs.readFileSync(i.skillFile, 'utf8')
    if (sha1(cur) !== i.skillHash) return false
    fs.rmSync(i.skillFile)
    const dir = path.dirname(i.skillFile)
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir)
  } catch {
    /* already gone */
  }
  delete i.skillFile
  delete i.skillHash
  return true
}

/** The user approves a ready candidate (or brings back a retired lesson). */
export function promoteExperience(home: string, id: string, o: { now?: Date; force?: boolean } = {}): ExperienceItem {
  return mutate(
    home,
    id,
    (i, _d, at) => {
      if (i.status === 'active') return i
      if (i.status === 'candidate' && !o.force && !experienceReady(i))
        throw new ExperienceError(`Not ready: needs ${EXPERIENCE_MIN_RUNS} successful runs in different sessions (has ${runs(i)}).`, 'not-ready')
      const prev = snap(i)
      if (i.kind === 'skill') writeSkill(i, home)
      i.history.push({ at, action: i.status === 'retired' ? 'reactivated' : 'promoted', by: 'user', prev })
      i.status = 'active'
      i.promotedAt ??= at
      i.updatedAt = at
      return i
    },
    o.now,
  )
}

/** Stop using an active lesson without deleting it. */
export function retireExperience(home: string, id: string, now = new Date(), reason?: string): ExperienceItem & { skillKept?: boolean } {
  const why = retireReason(reason)
  return mutate(
    home,
    id,
    (i, _d, at) => {
      if (i.status !== 'active') throw new ExperienceError('Only an active experience can be retired.', 'bad-input')
      const prev = snap(i)
      const removed = removeSkill(i)
      i.history.push({ at, action: 'retired', by: 'user', prev, ...(why ? { reason: why } : {}) })
      i.status = 'retired'
      i.updatedAt = at
      return removed ? i : { ...i, skillKept: true }
    },
    now,
  )
}

export const EXPERIENCE_REASON_MAX = 200
/** the user's "why I retired it" (checked like lesson text; '' / undefined = no reason) */
export function retireReason(reason?: string): string | undefined {
  if (reason === undefined || reason === null) return undefined
  if (typeof reason !== 'string') throw new ExperienceError('reason must be text', 'bad-input')
  const r = clean(reason).replace(/\s+/g, ' ')
  if (!r) return undefined
  if (r.length > EXPERIENCE_REASON_MAX) throw new ExperienceError(`The reason can be at most ${EXPERIENCE_REASON_MAX} characters.`, 'too-long')
  const secret = memorySecretReason(r)
  if (secret) throw new ExperienceError(`Not kept: ${secret}. Experience never stores secrets.`, 'secret')
  return r
}

/** The user rewrites a lesson (an active skill's SKILL.md is rewritten when it is still ours). */
export function editExperience(home: string, id: string, patch: { title?: string; text?: string }, now = new Date()): ExperienceItem {
  return mutate(
    home,
    id,
    (i, _d, at) => {
      const p = validateProposal({ kind: i.kind, title: patch.title ?? i.title, text: patch.text ?? i.text, scope: i.scope, ...(i.skillName ? { skillName: i.skillName } : {}), ...(i.target ? { target: i.target } : {}) })
      if (p.title === i.title && p.text === i.text) return i
      const prev = snap(i)
      i.title = p.title
      i.text = p.text
      if (i.kind === 'skill' && i.status === 'active') {
        if (!removeSkill(i)) throw new ExperienceError(`${prev.skillFile} was changed by hand; edit that file instead.`, 'conflict')
        writeSkill(i, home)
      }
      i.history.push({ at, action: 'edited', by: 'user', prev })
      i.updatedAt = at
      return i
    },
    now,
  )
}

/** a history entry rollback may undo: a user change, or an automatic retire */
export const experienceUndoable = (h: ExperienceHistoryEntry) => (h.by === 'user' || (h.action === 'retired' && !!h.auto)) && !!h.prev && h.action !== 'rolled-back'

/** Undo the last user change (promote / edit / retire / restore) or automatic retire. */
export function rollbackExperience(home: string, id: string, now = new Date()): { item: ExperienceItem; undid: ExperienceAction } {
  return mutate(
    home,
    id,
    (i, _d, at) => {
      // the newest user change not undone yet (repeated rollbacks walk further back)
      const undone = new Set(i.history.map((h) => h.undoes).filter((n): n is number => typeof n === 'number'))
      let pick = -1
      for (let k = i.history.length - 1; k >= 0; k--) {
        const h = i.history[k]!
        if (experienceUndoable(h) && !undone.has(k)) {
          pick = k
          break
        }
      }
      if (pick < 0) throw new ExperienceError('Nothing to undo for this experience.', 'nothing-to-undo')
      const h = i.history[pick]!
      const prev = h.prev!
      const cur = snap(i)
      if (i.status === 'active' && i.kind === 'skill' && !removeSkill(i)) throw new ExperienceError(`${i.skillFile} was changed by hand; it was left as is.`, 'conflict')
      i.title = prev.title
      i.text = prev.text
      i.status = prev.status
      if (i.status === 'active' && i.kind === 'skill') writeSkill(i, home)
      if (i.status !== 'active' && h.action === 'promoted') delete i.promotedAt
      i.history.push({ at, action: 'rolled-back', by: 'user', prev: cur, undoes: pick })
      i.updatedAt = at
      return { item: i, undid: h.action }
    },
    now,
  )
}

/**
 * Delete a lesson: leaves a tombstone so it is not proposed again (restoreExperience brings it back).
 * `reason` (optional, ≤ 200 chars) is kept on the tombstone and shown to the agent; without one, the retire
 * reason the lesson had (the user's or the automatic note) carries over.
 */
export function deleteExperience(home: string, id: string, now = new Date(), reason?: string): { tombstone: ExperienceTombstone; skillKept: boolean } {
  const why = retireReason(reason)
  const d = loadExperience(home)
  const k = d.items.findIndex((x) => x.id === id)
  if (k < 0) throw new ExperienceError('No such experience.', 'not-found')
  const i = d.items[k]!
  const had = experienceRetiredWhy(i)
  const kept = !removeSkill(i)
  d.items.splice(k, 1)
  const t: ExperienceTombstone = { id: i.id, kind: i.kind, title: i.title, signature: sigOf(i), scope: i.scope, ...(i.project ? { project: i.project } : {}), deletedAt: now.toISOString(), item: { ...i } }
  if (why) Object.assign(t, { reason: why, reasonBy: 'user' as const })
  else if (had?.reason) Object.assign(t, { reason: had.reason, reasonBy: had.by })
  if (t.item.status === 'active') t.item.status = 'retired'
  d.tombstones = [...d.tombstones.filter((x) => x.id !== id), t]
  save(home, d)
  return { tombstone: t, skillKept: kept }
}

/** give a deleted lesson a reason (shown to the agent), or clear it (`undefined` / '') */
export function setTombstoneReason(home: string, id: string, reason?: string | null): ExperienceTombstone {
  const why = retireReason(reason ?? undefined)
  const d = loadExperience(home)
  const t = d.tombstones.find((x) => x.id === id)
  if (!t) throw new ExperienceError('No deleted experience with that id.', 'not-found')
  if (why) Object.assign(t, { reason: why, reasonBy: 'user' as const })
  else {
    delete t.reason
    delete t.reasonBy
  }
  save(home, d)
  return t
}

/** tombstones for lessons that applied in `cwd` (user-wide + this folder's), newest last */
export function tombstonesFor(home: string, cwd: string, d = loadExperience(home)): ExperienceTombstone[] {
  return d.tombstones.filter((t) => t.scope === 'user' || (t.project && inProject(t.project, cwd)))
}

/** Bring a deleted lesson back (as a candidate or retired, never straight to active) and drop its tombstone. */
export function restoreExperience(home: string, id: string, now = new Date()): ExperienceItem {
  const d = loadExperience(home)
  const t = d.tombstones.find((x) => x.id === id)
  if (!t) throw new ExperienceError('No deleted experience with that id.', 'not-found')
  if (d.items.length >= EXPERIENCE_MAX_ITEMS) throw new ExperienceError(`Experience is full (${EXPERIENCE_MAX_ITEMS}).`, 'full')
  const at = now.toISOString()
  const item: ExperienceItem = { ...t.item, updatedAt: at, history: [...t.item.history, { at, action: 'restored', by: 'user' }] }
  delete item.skillFile
  delete item.skillHash
  d.items.push(item)
  d.tombstones = d.tombstones.filter((x) => x.id !== id)
  save(home, d)
  return item
}

/** Forget a tombstone without restoring (the lesson may be proposed again). */
export function forgetTombstone(home: string, id: string): boolean {
  const d = loadExperience(home)
  const n = d.tombstones.length
  d.tombstones = d.tombstones.filter((x) => x.id !== id)
  if (d.tombstones.length === n) return false
  save(home, d)
  return true
}

/**
 * Words for relevance ranking: Latin / digit words (lower case, stop words dropped) plus CJK character bigrams
 * (Chinese and Japanese have no spaces, so "运行单元测试" → 运行 行单 单元 元测 测试).
 */
export function relevanceTokens(s: string): Set<string> {
  const out = new Set<string>()
  const text = s.toLowerCase().normalize('NFKC')
  for (const w of text.split(/[^\p{L}\p{N}_./-]+/u)) {
    if (!w) continue
    const cjk = w.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)
    const latin = w.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu, ' ').split(/\s+/)
    for (const l of latin) if (l && l.length > 1 && !STOP.has(l)) out.add(l)
    for (const run of cjk ?? []) {
      if (run.length === 1) out.add(run)
      for (let k = 0; k + 1 < run.length; k++) out.add(run.slice(k, k + 2))
    }
  }
  return out
}

/** how well a lesson fits `query` (0 = no words in common); its target (role / tool name) counts double */
export function experienceRelevance(i: Pick<ExperienceItem, 'title' | 'text' | 'target'>, query: Set<string>): number {
  if (!query.size) return 0
  const mine = relevanceTokens(`${i.title} ${i.text}`)
  let hits = 0
  for (const w of mine) if (query.has(w)) hits++
  if (i.target && query.has(i.target.toLowerCase())) hits += 2
  return mine.size ? hits / Math.sqrt(mine.size) : 0
}

/**
 * Active prompt lessons (rules, sub-agent role notes, tool notes) for `cwd`, capped. With a `query` (the chat's
 * title and latest messages) the most relevant come first; ties and an empty query fall back to most-proven,
 * then newest. Skills are not listed: they are SKILL.md files.
 */
export function activeRulesFor(home: string, cwd: string, o: { query?: string; limit?: number } = {}): ExperienceItem[] {
  const q = relevanceTokens(o.query ?? '')
  return experienceFor(home, cwd)
    .filter((i) => i.status === 'active' && PROMPT_KINDS.includes(i.kind))
    .map((i) => ({ i, r: experienceRelevance(i, q) }))
    .sort((a, b) => b.r - a.r || runs(b.i) - runs(a.i) || (b.i.promotedAt ?? '').localeCompare(a.i.promotedAt ?? ''))
    .slice(0, o.limit ?? EXPERIENCE_PROMPT_LIMIT)
    .map((x) => x.i)
}

/** Attribution: these experiences were put in this session's prompt. */
export function noteExperienceUse(home: string, ids: string[], sessionId: string, now = new Date()) {
  if (!ids.length) return
  const d = loadExperience(home)
  let changed = false
  for (const i of d.items) {
    if (!ids.includes(i.id) || i.uses.sessions.includes(sessionId)) continue
    i.uses.count++
    i.uses.sessions = [...i.uses.sessions, sessionId].slice(-20)
    i.uses.lastAt = now.toISOString()
    changed = true
  }
  if (changed) save(home, d)
}

/**
 * The `<experience>` block for the system prompt ('' when there is nothing to say). `tools` (names of the tools this
 * session has) drops tool notes for tools it doesn't have.
 */
export function experiencePrompt(rules: ExperienceItem[], o: { tool: boolean; retired?: Array<ExperienceItem & { why: ExperienceRetiredWhy }>; tools?: string[] }): string {
  const lines: string[] = []
  const line = (r: ExperienceItem) => `- [${r.id}] ${r.title}: ${r.text.replace(/\n+/g, ' ')} (${runs(r)} runs${r.scope === 'project' ? ', this project' : ''})`
  const plain = rules.filter((r) => r.kind === 'rule')
  const roles = rules.filter((r) => r.kind === 'role' && r.target)
  const notes = rules.filter((r) => r.kind === 'tool-note' && r.target && (!o.tools || o.tools.includes(r.target)))
  if (plain.length || roles.length || notes.length) {
    lines.push('Lessons learned from your earlier successful runs, each approved by the user. Follow them when they apply; if one shaped what you did, mention its id (e.g. "per exp_1a2b3c4d"). Tell the user if one looks wrong or out of date.')
    for (const r of plain) lines.push(line(r))
  }
  if (roles.length) {
    lines.push('Sub-agent role notes: when you delegate to one of these roles, include its note in the brief.')
    for (const r of roles) lines.push(`- (${r.target}) ${line(r).slice(2)}`)
  }
  if (notes.length) {
    lines.push('Tool notes: how to use these tools well here.')
    for (const r of notes) lines.push(`- (${r.target}) ${line(r).slice(2)}`)
  }
  const retired = retiredExperiencePrompt(o.retired ?? [])
  if (retired) lines.push(`${lines.length ? '\n' : ''}${retired}`)
  if (o.tool)
    lines.push(
      `${lines.length ? '\n' : ''}After you have finished a task successfully, if you learned something reusable and non-obvious about this project or workflow (the right test/build command, a gotcha, a fixed procedure), call ${PROPOSE_EXPERIENCE_TOOL} once with it. It only counts if the run ends well, and the user must approve it after it worked in ${EXPERIENCE_MIN_RUNS}+ separate sessions. Do not propose one-off details, things already listed above, or anything about the user personally.`,
    )
  return lines.length ? `<experience>\n${lines.join('\n')}\n</experience>` : ''
}

export interface ExperienceStage {
  proposals: ExperienceProposal[]
}

/** `ProposeExperience`: stage one lesson for this turn; it becomes evidence only if the turn ends successfully. */
export function createProposeExperienceTool(o: { stage: ExperienceStage; home: string; cwd: string }): AgentTool<{ kind: ExperienceKind; title: string; text: string; skill_name?: string; target?: string; scope?: ExperienceScope; note?: string }> {
  return defineTool({
    name: PROPOSE_EXPERIENCE_TOOL,
    kind: 'read',
    description: `Propose a reusable lesson learned in this run, for future sessions. kind "rule" = one short instruction (max ${EXPERIENCE_RULE_MAX} chars, e.g. "Run the unit tests with pnpm test -- --run; plain pnpm test starts watch mode"); kind "skill" = a small procedure with numbered steps (max ${EXPERIENCE_SKILL_MAX} chars) saved as a skill; kind "role" = guidance for one sub-agent role (target = the role name, max ${EXPERIENCE_ROLE_MAX} chars); kind "tool-note" = how to use one tool well here (target = the tool name, max ${EXPERIENCE_TOOL_NOTE_MAX} chars). scope "project" (default) = this folder only, "user" = every project. It counts only if this run ends successfully, and it is used only after it held in ${EXPERIENCE_MIN_RUNS}+ separate successful sessions AND the user approved it. Never include secrets or personal data.`,
    inputSchema: z.object({
      kind: z.enum(['rule', 'skill', 'role', 'tool-note']),
      title: z.string().describe('Short name, e.g. "Unit tests need --run"'),
      text: z.string().describe('The rule, or the skill steps'),
      skill_name: z.string().optional().describe('kebab-case name for a skill (default: from the title)'),
      target: z.string().optional().describe('kind "role": the sub-agent role name; kind "tool-note": the tool name'),
      scope: z.enum(['user', 'project']).optional(),
      note: z.string().optional().describe('One line on what this run was, as evidence'),
    }),
    subject: () => ({ tool: PROPOSE_EXPERIENCE_TOOL, kind: 'read', paths: [] }),
    async execute(i) {
      try {
        const p = validateProposal({ kind: i.kind, title: i.title, text: i.text, ...(i.skill_name ? { skillName: i.skill_name } : {}), ...(i.target ? { target: i.target } : {}), scope: i.scope ?? 'project', ...(i.note ? { note: i.note } : {}) })
        const d = loadExperience(o.home)
        const where = { scope: p.scope, ...(p.scope === 'project' ? { project: path.resolve(o.cwd) } : {}) }
        const grave = tombstoneFor(d, { ...p, ...where })
        if (grave)
          return {
            output: `Not proposed: the user deleted a similar lesson before${grave.reason ? ` (${grave.id}${grave.reasonBy === 'agent' ? `: ${grave.reason}` : `, the user's reason: "${grave.reason}"`})` : ''}. Do not propose it again.`,
            isError: false,
          }
        if (o.stage.proposals.length >= EXPERIENCE_STAGE_LIMIT) return { output: `At most ${EXPERIENCE_STAGE_LIMIT} lessons per turn; keep the most useful ones.`, isError: true }
        const sig = experienceSignature(p.kind, p.title, p.text)
        const same = experienceFor(o.home, o.cwd, d).find((x) => x.kind === p.kind && sameWhere(x, where) && similarity(sigOf(x), sig) >= EXPERIENCE_SIMILAR)
        o.stage.proposals.push({ kind: p.kind, title: p.title, text: p.text, scope: p.scope, ...(p.skillName ? { skillName: p.skillName } : {}), ...(p.target ? { target: p.target } : {}), ...(p.note ? { note: p.note } : {}) })
        const why = same?.status === 'retired' ? experienceRetiredWhy(same) : undefined
        const tail = same
          ? same.status === 'retired'
            ? ` It matches retired lesson ${same.id}${why?.reason ? ` (${why.by === 'user' ? `the user retired it: "${why.reason}"` : why.reason})` : ' (the user retired it)'}. It stays retired and unused unless the user brings it back; only propose it when this run clearly shows it is right.`
            : same.status === 'active'
            ? ` It matches active lesson ${same.id}; this run adds evidence.`
            : ` It matches candidate ${same.id} (${runs(same)} run${runs(same) === 1 ? '' : 's'} so far); this run adds one more if it ends well.`
          : ' It becomes a candidate if this run ends well.'
        return { output: `Staged: ${p.kind} "${p.title}" (${p.scope === 'project' ? 'this project' : 'all projects'}).${tail} Only the user can approve it. Finish your answer normally.` }
      } catch (e: any) {
        return { output: e?.message ?? String(e), isError: true }
      }
    },
  })
}

/** Experience on/off for new sessions, in ~/.ode/settings.json (`experience.enabled`); other settings are kept. */
export function saveExperienceEnabled(home: string, enabled: boolean): boolean {
  if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false')
  saveExperienceSetting(home, { enabled })
  return enabled
}

/** write experience settings (`enabled`, `autoRetire`) into ~/.ode/settings.json, keeping the rest */
export function saveExperienceSetting(home: string, patch: { enabled?: boolean; autoRetire?: boolean }): void {
  for (const [k, v] of Object.entries(patch)) if (typeof v !== 'boolean') throw new Error(`${k} must be true or false`)
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s.experience && typeof s.experience === 'object' && !Array.isArray(s.experience) ? (s.experience as Record<string, unknown>) : {}
  s.experience = { ...cur, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

export * from './transfer'
export * from './harm'
