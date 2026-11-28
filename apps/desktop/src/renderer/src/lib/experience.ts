// BL-083b: Settings → Memory → Experience and the end-of-turn lesson chip — grouping, labels and badges
// (pure logic, tested in test/experience-ui.test.ts)
import type { ExperienceRecordedItem, ExperienceRefreshedItem, ExperienceRetiredItem } from '@ode/client'
import type { ExperienceEntry, ExperienceImportResponse, ExperienceResponse, ExperienceTombstoneEntry } from '@ode/server'
import { folderName, type MemoryChip } from './memory'
import { t, tn } from '../i18n'

export type ExperienceGroupKey = 'ready' | 'active' | 'candidate' | 'retired'
export interface ExperienceGroup {
  key: ExperienceGroupKey
  title: string
  hint: string
  items: ExperienceEntry[]
}

export const EXPERIENCE_GROUPS: Array<Omit<ExperienceGroup, 'items'>> = [
  { key: 'ready', title: 'Ready to approve', hint: 'Held in enough separate chats. Approve to start using it.' },
  { key: 'active', title: 'In use', hint: 'Given to new chats (rules) or available as skills.' },
  { key: 'candidate', title: 'Collecting evidence', hint: 'Proposed by the agent; waiting for more successful chats.' },
  { key: 'retired', title: 'Retired', hint: 'Kept for reference; not used.' },
]

export const experienceGroupKey = (e: Pick<ExperienceEntry, 'ready' | 'status'>): ExperienceGroupKey => (e.status === 'candidate' && e.ready ? 'ready' : e.status)

const newest = (a: ExperienceEntry, b: ExperienceEntry) => b.updatedAt.localeCompare(a.updatedAt)

/** Ready, in use, collecting evidence, retired; newest first inside each; empty groups dropped. */
export function groupExperience(items: ExperienceEntry[]): ExperienceGroup[] {
  return EXPERIENCE_GROUPS.map((g) => ({ ...g, items: items.filter((i) => experienceGroupKey(i) === g.key).sort(newest) })).filter((g) => g.items.length)
}

/** every word must match the title, text, skill name, evidence notes or project folder */
export function filterExperience(items: ExperienceEntry[], q: string): ExperienceEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  return items.filter((i) => {
    const hay = `${i.title} ${i.text} ${i.skillName ?? ''} ${i.project ?? ''} ${i.evidence.map((e) => e.note ?? '').join(' ')}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** lessons waiting for the user's approval (only ones that reach this folder when `applies` is known) */
export const readyCount = (r: Pick<ExperienceResponse, 'items'> | undefined) => r?.items.filter((i) => i.status === 'candidate' && i.ready && i.applies !== false).length ?? 0

/** "2 / 2 runs" for candidates, "3 runs" otherwise */
export function runsLabel(e: Pick<ExperienceEntry, 'runs' | 'status'>, minRuns: number): string {
  if (e.status === 'candidate') return t('{done} / {min} runs', { done: Math.min(e.runs, minRuns), min: minRuns }) + (e.runs > minRuns ? ` (+${e.runs - minRuns})` : '')
  return tn(e.runs, '{n} run', '{n} runs')
}

/** "Everywhere" or "Only shop" */
export const scopeLabel = (e: Pick<ExperienceEntry, 'scope' | 'project'>) => (e.scope === 'user' ? t('Everywhere') : t('Only {name}', { name: folderName(e.project) || t('this project') }))

/** "used in 4 chats · 14×" */
export function usesLabel(e: Pick<ExperienceEntry, 'uses' | 'kind' | 'status'>): string {
  if (!e.uses.count) return e.status === 'active' ? (e.kind === 'skill' ? t('Available as a skill; not used yet') : t('Not used yet')) : ''
  const n = e.uses.sessions.length
  return tn(n, 'Used in {n} chat · {count}×', 'Used in {n} chats · {count}×', { count: e.uses.count })
}

export const ACTION: Record<string, string> = {
  proposed: 'Proposed',
  evidence: 'Held again',
  promoted: 'Approved',
  edited: 'Edited',
  retired: 'Retired',
  reactivated: 'Reactivated',
  'rolled-back': 'Undone',
  restored: 'Restored',
  imported: 'Imported',
}
/** "Approved by you", "Proposed by the agent", BL-197 "Retired automatically" */
export const historyLabel = (h: { action: string; by: 'agent' | 'user'; auto?: unknown }) =>
  h.action === 'retired' && h.auto ? t('Retired automatically') : ACTION[h.action] ? t(`${ACTION[h.action]} ${h.by === 'user' ? 'by you' : 'by the agent'}`) : `${h.action} ${h.by === 'user' ? t('by you') : t('by the agent')}`

/** what Undo would revert (newest user change or automatic retire that isn't undone yet), for the button's tooltip */
export function undoHint(e: Pick<ExperienceEntry, 'canUndo' | 'history'>): string | undefined {
  if (!e.canUndo) return undefined
  const last = [...e.history].reverse().find((h) => (h.by === 'user' || (h.action === 'retired' && h.auto)) && h.action !== 'rolled-back')
  if (last?.action === 'retired' && last.auto) return t('Undo the automatic retire (use it again)')
  return last ? t('Undo “{action}”', { action: (ACTION[last.action] ? t(ACTION[last.action]!) : last.action).toLowerCase() }) : t('Undo the last change')
}

export interface RecordedLine {
  id: string
  title: string
  kind: 'rule' | 'skill'
  tone: 'new' | 'more' | 'ready' | 'active' | 'approved' | 'gone'
  label: string
  canApprove: boolean
}

/**
 * The end-of-turn chip: one line per recorded lesson. `live` = the store now (the chip outlives the turn, so it shows
 * "Approved" once the user approved, and drops the button when the lesson was retired or deleted meanwhile).
 */
export function recordedLines(items: ExperienceRecordedItem[], minRuns: number, live?: Pick<ExperienceResponse, 'items'>): RecordedLine[] {
  return items.map((r) => {
    const now = live?.items.find((i) => i.id === r.id)
    const base = { id: r.id, title: r.title, kind: r.kind, canApprove: false }
    const skill = r.kind === 'skill'
    if (live && !now) return { ...base, tone: 'gone', label: skill ? t('skill deleted') : t('lesson deleted') }
    if (now?.status === 'retired') return { ...base, tone: 'gone', label: skill ? t('skill retired') : t('lesson retired') }
    if (now?.status === 'active' && r.status !== 'active') return { ...base, tone: 'approved', label: t('Approved · in use') }
    if (r.status === 'active') return { ...base, tone: 'active', label: tn(r.runs, 'Held again · {n} run', 'Held again · {n} runs') }
    const runs = Math.max(r.runs, now?.runs ?? 0)
    if (r.ready || now?.ready) return { ...base, tone: 'ready', label: t('Ready to approve · {done}/{need} runs', { done: Math.min(runs, minRuns), need: minRuns }), canApprove: true }
    return { ...base, tone: r.created ? 'new' : 'more', label: t(r.created ? (skill ? 'New skill · {done}/{need} runs' : 'New lesson · {done}/{need} runs') : 'Held again · {done}/{need} runs', { done: runs, need: minRuns }) }
  })
}

/** text for the experience on/off switch */
export function experienceSwitchNote(r: Pick<ExperienceResponse, 'enabled' | 'memoryEnabled' | 'minRuns'>): string {
  if (!r.memoryEnabled) return t('Needs memory: turn on “Use memory” in the Memories tab first. Lessons are kept.')
  if (!r.enabled) return t('Off: the agent doesn’t propose lessons and approved ones aren’t used. Everything is kept.')
  return t('After a chat that went well the agent may propose a lesson. It is used only after it held in {n} separate chats and you approve it.', { n: r.minRuns })
}

/** the composer memory chip with a "lessons ready" badge */
export function withLessons(chip: MemoryChip | undefined, r: Pick<ExperienceResponse, 'items'> | undefined): MemoryChip | undefined {
  const n = readyCount(r)
  if (!chip || !n) return chip
  return { ...chip, ready: n, title: `${chip.title} ${tn(n, '{n} lesson is ready for your approval.', '{n} lessons are ready for your approval.')}` }
}

// ---- BL-181: Export / Import on the Experience page ----

export type ExperienceExportPick = 'active' | 'here' | 'all'
export interface ExperienceExportChoice {
  pick: ExperienceExportPick
  title: string
  sub: string
  n: number
}

/** The Export ▾ choices with how many lessons each would hold ("here" only when a folder is open). */
export function experienceExportChoices(items: ExperienceEntry[], cwd?: string): ExperienceExportChoice[] {
  const active = items.filter((i) => i.status === 'active')
  const out: ExperienceExportChoice[] = [{ pick: 'active', title: t('Lessons in use'), sub: t('Approved rules and skills, for another computer or a teammate'), n: active.length }]
  if (cwd) out.push({ pick: 'here', title: t('In use in {name}', { name: folderName(cwd) || t('this project') }), sub: t('Only what applies in this folder: everywhere lessons and its own'), n: active.filter((i) => i.applies !== false).length })
  out.push({ pick: 'all', title: t('Everything'), sub: t('Also lessons still collecting evidence and retired ones'), n: items.length })
  return out
}

/** what the export request asks for */
export const experienceExportQuery = (pick: ExperienceExportPick, cwd?: string): { cwd?: string; statuses?: Array<'active' | 'candidate' | 'retired'> } =>
  pick === 'all' ? { statuses: ['active', 'candidate', 'retired'] } : pick === 'here' && cwd ? { cwd } : {}

/** ode-agent-lessons-2026-10-31.json */
export const experienceExportName = (now = new Date()) => `ode-agent-lessons-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.json`

export const EXPERIENCE_IMPORT_ACCEPT = '.json,application/json'
/** same limit as the server (EXPERIENCE_IMPORT_MAX_CHARS is 1 MB of text) */
export const EXPERIENCE_IMPORT_MAX_BYTES = 1_000_000

export const experienceImportFormatLabel = (f: ExperienceImportResponse['format']) =>
  f === 'ode-agent' ? t('A Ode Agent lesson export') : f === 'store' ? t('An experience.json file') : t('JSON list')

const SKIP: Record<string, string> = {
  have: 'Already here',
  deleted: 'You deleted it before',
  'no-folder': 'Its project folder isn’t on this computer',
  secret: 'Looks like a secret — never stored',
  'too-long': 'Too long',
  empty: 'Empty',
  full: 'Experience is full',
  'bad-entry': 'Not a lesson',
}
export const experienceSkipReason = (code: string) => t(SKIP[code] ?? 'Not a lesson')

/** project lessons that were left out only because their folder isn't here (the folder switch brings them in) */
export const noFolderCount = (r: Pick<ExperienceImportResponse, 'skipped'>) => r.skipped.filter((s) => s.code === 'no-folder').length

/** "Ready · 4 runs there" / "1 run there" / "no runs there yet" for a lesson in the preview or on a row */
export function importedRunsLabel(runs: number, minRuns: number): string {
  if (runs >= minRuns) return tn(runs, 'Ready · {n} run there', 'Ready · {n} runs there')
  return runs ? tn(runs, '{n} run there', '{n} runs there') : t('no runs there yet')
}

/** the badge on an imported row: "Imported · 4 runs there" (just "Imported" once approved or with no runs) */
export function importedBadge(e: Pick<ExperienceEntry, 'imported' | 'status'>): string | undefined {
  if (!e.imported) return undefined
  if (e.status !== 'candidate' || !e.imported.runs) return t('Imported')
  return tn(e.imported.runs, 'Imported · {n} run there', 'Imported · {n} runs there')
}

export interface ExperienceImportSummary {
  title: string
  parts: string[]
  action: string
  canImport: boolean
}

/** the preview's headline, its small print and the button ("Add 3 lessons" / "Add 3 and approve 2") */
export function experienceImportSummary(r: Pick<ExperienceImportResponse, 'found' | 'added' | 'ready' | 'skipped'>, approve: boolean): ExperienceImportSummary {
  const n = r.added.length
  const title = !n ? t('Nothing new to add') : r.ready ? tn(n, '{n} new lesson · {ready} ready to approve', '{n} new lessons · {ready} ready to approve', { ready: r.ready }) : tn(n, '{n} new lesson to add', '{n} new lessons to add')
  const parts = [tn(r.found, '{n} found', '{n} found')]
  const have = r.skipped.filter((s) => s.code === 'have').length
  const gone = r.skipped.filter((s) => s.code === 'deleted').length
  const other = r.skipped.length - have - gone
  if (have) parts.push(tn(have, '{n} already here', '{n} already here'))
  if (gone) parts.push(tn(gone, '{n} you deleted before', '{n} you deleted before'))
  if (other) parts.push(tn(other, '{n} left out', '{n} left out'))
  const action = approve && r.ready ? t('Add {n} and approve {ready}', { n, ready: r.ready }) : tn(n, 'Add {n} lesson', 'Add {n} lessons')
  return { title, parts, action, canImport: n > 0 }
}

/** the note after an import */
export function experienceImportNote(r: Pick<ExperienceImportResponse, 'added' | 'approved' | 'approveFailed'>): string {
  const n = r.added.length
  const ok = r.approved?.length ?? 0
  const failed = r.approveFailed?.length ?? 0
  let s = ok
    ? tn(n, 'Added {n} lesson; {ok} approved, new chats use them from their next message.', 'Added {n} lessons; {ok} approved, new chats use them from their next message.', { ok })
    : tn(n, 'Added {n} lesson to review. Nothing is used until you approve it.', 'Added {n} lessons to review. Nothing is used until you approve them.')
  if (failed) s += ' ' + tn(failed, '{n} could not be approved: {why}', '{n} could not be approved: {why}', { why: r.approveFailed!.map((f) => `${f.title} (${f.reason})`).join('; ') })
  return s
}

// ---- BL-191: lessons for one chat (the composer chip, the chat ⋯ menu, Memory → Experience "This chat") ----

/** what the session detail says about lessons (BL-190 server fields) */
export interface ChatLessonsDetail {
  memory?: boolean
  experience?: boolean
  experienceOverride?: boolean
  experienceBlockedByMemory?: boolean
}
/** why lessons are on/off in this chat: the setting, this chat's own switch, or memory being off here */
export type ChatLessonsWhy = 'setting-on' | 'setting-off' | 'chat-on' | 'chat-off' | 'memory-off'
export interface ChatLessons {
  on: boolean
  why: ChatLessonsWhy
  /** this chat's own switch (undefined = follows the setting) */
  override?: boolean
  /** the one-line explanation under the "This chat" switch */
  note: string
}

/**
 * Lessons in this chat. Memory off (here or in settings) always wins — lessons need memory — then the chat's own
 * switch, then the "Learn from experience" setting. `settingOn` = experience.enabled, `memoryOn` = memory.enabled.
 */
export function chatLessons(d: ChatLessonsDetail, settingOn: boolean, memoryOn = true): ChatLessons {
  const override = d.experienceOverride
  if (!(d.memory ?? memoryOn) || (d.experienceBlockedByMemory && !d.experience)) {
    return { on: false, why: 'memory-off', override, note: t('Off because this chat doesn’t use memory. Lessons need memory; turn memory on for this chat first.') }
  }
  if (override === false) return { on: false, why: 'chat-off', override, note: t('Off for this chat only: the agent won’t propose lessons here and approved ones aren’t used.') }
  if (override === true) return { on: true, why: 'chat-on', override, note: settingOn ? t('On for this chat, even if you turn the setting off.') : t('On for this chat only.') }
  return settingOn ? { on: true, why: 'setting-on', note: t('Follows the setting above (on).') } : { on: false, why: 'setting-off', note: t('Follows the setting above (off).') }
}

/** the PATCH value for the chat's lessons switch: matching the setting goes back to "follow the setting" (null) */
export const lessonsSwitchValue = (on: boolean, settingOn: boolean): boolean | null => (on === settingOn ? null : on)

/** the composer memory chip with a "lessons off" mark when only this chat turned lessons off (memory still on) */
export function withChatLessons(chip: MemoryChip | undefined, l: ChatLessons | undefined): MemoryChip | undefined {
  if (!chip || !chip.on || l?.why !== 'chat-off') return chip
  return { ...chip, lessonsOff: true, title: `${chip.title} ${t('Lessons are off for this chat.')}` }
}

/** the chat ⋯ menu entry for any chat in the list (`s.experience` = its saved switch) */
export function chatLessonsAction(s: { memory?: boolean; experience?: boolean }, o: { memory: boolean; lessons: boolean }): { id: 'lessons-off' | 'lessons-on'; label: string; disabled?: boolean; reason?: string } {
  if (!(s.memory ?? o.memory)) return { id: 'lessons-on', label: 'Turn lessons on for this chat', disabled: true, reason: 'Memory is off for this chat, so lessons are off too' }
  return (s.experience ?? o.lessons) ? { id: 'lessons-off', label: 'Turn lessons off for this chat' } : { id: 'lessons-on', label: 'Turn lessons on for this chat' }
}

// ---- BL-197: evidence of harm on the Experience page and in the chat (BL-196 server fields) ----

type HarmRule = ExperienceResponse['harm']
const DEFAULT_HARM: HarmRule = { minFails: 3, ratio: 2 }
const isHarmful = (failed: number, ok: number, h: HarmRule) => failed >= h.minFails && failed >= h.ratio * ok

export interface HarmInfo {
  /** "3 of 4 chats got stuck" / "4 chats ended well" */
  label: string
  /** ok = no stuck chats; watch = some; close = one more stuck chat retires it; harmful = over the line */
  tone: 'ok' | 'watch' | 'close' | 'harmful'
  /** tooltip: the loop / out-of-steps split and the rule */
  title: string
}

/** How chats that used an in-use lesson ended since it was approved (undefined when there is nothing to show). */
export function harmInfo(e: Pick<ExperienceEntry, 'status' | 'kind' | 'outcomes'>, harm: HarmRule = DEFAULT_HARM, autoRetire = true): HarmInfo | undefined {
  const o = e.outcomes
  if (e.status !== 'active' || !o || o.failed + o.ok === 0) return undefined
  const total = o.failed + o.ok
  const rule = t('Retired automatically once {min} chats got stuck and that’s at least {ratio}× the ones that went well.', { min: harm.minFails, ratio: harm.ratio })
  if (!o.failed) return { label: tn(o.ok, '{n} chat ended well', '{n} chats ended well'), tone: 'ok', title: tn(o.ok, 'Since it was approved, {n} chat that used it ended well.', 'Since it was approved, {n} chats that used it ended well.') }
  const how = [o.loop ? tn(o.loop, '{n} loop', '{n} loops') : '', o.maxSteps ? tn(o.maxSteps, '{n} out of steps', '{n} out of steps') : ''].filter(Boolean).join(', ')
  const label = t('{failed} of {total} chats got stuck', { failed: o.failed, total })
  const auto = e.kind === 'rule' && autoRetire
  const title = `${t('Since it was approved: {how}.', { how })} ${e.kind !== 'rule' ? t('Skills are never retired automatically.') : autoRetire ? rule : t('Retiring automatically is off.')}`
  if (o.harmful || isHarmful(o.failed, o.ok, harm)) return { label, tone: 'harmful', title }
  if (auto && isHarmful(o.failed + 1, o.ok, harm)) return { label: `${label} · ${t('one more retires it')}`, tone: 'close', title }
  return { label, tone: 'watch', title }
}

export interface RetiredWhy {
  by: 'auto' | 'user' | 'agent'
  /** "Retired automatically: 3 of 4 chats that used it got stuck." / "You retired it: “…”" */
  text: string
  /** the agent sees a reason for retired rules and is told not to follow them */
  toldAgent: boolean
}

/** why a retired lesson was retired (undefined for others) */
export function retiredWhy(e: Pick<ExperienceEntry, 'status' | 'kind' | 'retired'>): RetiredWhy | undefined {
  if (e.status !== 'retired') return undefined
  const r = e.retired
  if (!r) return { by: 'user', text: t('Retired by you.'), toldAgent: false }
  const told = e.kind === 'rule' && !!r.reason
  if (r.auto) return { by: 'auto', text: t('Retired automatically: {failed} of {total} chats that used it got stuck (a loop or out of steps).', { failed: r.auto.failed, total: r.auto.failed + r.auto.ok }), toldAgent: told }
  if (r.by === 'agent') return { by: 'agent', text: r.reason ? t('Retired by the agent: “{reason}”', { reason: r.reason }) : t('Retired by the agent.'), toldAgent: told }
  return { by: 'user', text: r.reason ? t('You retired it: “{reason}”', { reason: r.reason }) : t('Retired by you (no reason given).'), toldAgent: told }
}

/** the note under "Retire lessons that keep going wrong" */
export function autoRetireNote(r: Pick<ExperienceResponse, 'autoRetire' | 'harm'>): string {
  const h = r.harm ?? DEFAULT_HARM
  return r.autoRetire
    ? t('When {min} chats that used an approved rule got stuck (a loop or out of steps) and that’s at least {ratio}× the ones that went well, it is retired with a note. Undo brings it back.', { min: h.minFails, ratio: h.ratio })
    : t('Off: approved lessons stay in use however their chats end. Stuck chats are still counted here.')
}

/** the reason box on Retire: trimmed, ≤ 200 chars (the server's limit), undefined when empty */
export const RETIRE_REASON_MAX = 200
export const retireReason = (s: string): string | undefined => s.replace(/\s+/g, ' ').trim().slice(0, RETIRE_REASON_MAX) || undefined

export interface RetiredLine {
  id: string
  title: string
  /** "3 of 4 chats with it got stuck" */
  label: string
  /** retired = still retired (Undo offered); back = in use again; gone = deleted */
  state: 'retired' | 'back' | 'gone'
  canUndo: boolean
}

/** the chat row after a turn retired lessons: one line each, followed live against the store (`live`) */
export function retiredLines(items: ExperienceRetiredItem[], live?: Pick<ExperienceResponse, 'items'>): RetiredLine[] {
  return items.map((r) => {
    const now = live?.items.find((i) => i.id === r.id)
    const label = t('{failed} of {total} chats with it got stuck', { failed: r.failed, total: r.failed + r.ok })
    const base = { id: r.id, title: r.title, label }
    if (live && !now) return { ...base, state: 'gone', canUndo: false }
    if (now && now.status !== 'retired') return { ...base, state: 'back', canUndo: false }
    return { ...base, state: 'retired', canUndo: !live || !!now?.canUndo }
  })
}

// ---------- BL-199: deleted lessons' reasons and lessons that change while a chat works ----------

/** what the Delete box says about a reason: a retired lesson's own reason carries over when you leave it empty */
export interface DeleteReasonHint {
  /** the retire reason that is kept when the box is left empty */
  carried?: string
  placeholder: string
  hint: string
}
export function deleteReasonHint(e: Pick<ExperienceEntry, 'kind' | 'status' | 'retired'>): DeleteReasonHint {
  const carried = e.status === 'retired' ? e.retired?.reason : undefined
  if (carried)
    return {
      carried,
      placeholder: t('Leave empty to keep the retire reason'),
      hint: e.kind === 'rule' ? t('Left empty, the agent is still told why it was retired: “{reason}”', { reason: carried }) : t('Kept with the deleted lesson.'),
    }
  return {
    placeholder: t('e.g. our API returns snake_case now'),
    hint: e.kind === 'rule' ? t('A reason is shown to the agent so it knows why, not just that it’s gone.') : t('Kept with the deleted lesson.'),
  }
}

/** the note after Delete */
export function deletedNote(r: { skillKept?: boolean; tombstone?: Pick<ExperienceTombstoneEntry, 'kind' | 'reason'> }, gave: boolean): string {
  if (r.skillKept) return t('Deleted. Its skill file was changed by hand, so it was kept.')
  if (r.tombstone?.kind === 'rule' && r.tombstone.reason) return gave ? t('Deleted. The agent is told why, so it won’t bring it back.') : t('Deleted. The agent is still told why it was retired.')
  return t('Deleted. Restore it from “Deleted” below.')
}

export interface TombstoneWhy {
  by: 'user' | 'agent' | 'none'
  text: string
  /** rules with a reason are listed in the prompt as "do NOT follow" */
  toldAgent: boolean
  /** the button that opens the reason box */
  action: string
}
/** why a deleted lesson was deleted (or that it has no reason yet) */
export function tombstoneWhy(tb: Pick<ExperienceTombstoneEntry, 'kind' | 'reason' | 'reasonBy'>): TombstoneWhy {
  if (!tb.reason) return { by: 'none', text: tb.kind === 'rule' ? t('No reason: the agent only knows it’s gone.') : t('No reason given.'), toldAgent: false, action: t('Add a reason') }
  const by = tb.reasonBy === 'agent' ? 'agent' : 'user'
  return {
    by,
    text: by === 'agent' ? t('Retired automatically before it was deleted: “{reason}”', { reason: tb.reason.replace(/^(Retired automatically:|已自动停用[:：])\s*/, '') }) : t('You deleted it: “{reason}”', { reason: tb.reason }),
    toldAgent: tb.kind === 'rule',
    action: by === 'agent' ? t('Write your own reason') : t('Edit reason'),
  }
}

/** the note after saving a deleted lesson's reason */
export function tombstoneReasonNote(kind: 'rule' | 'skill', reason: string | undefined): string {
  if (!reason) return kind === 'rule' ? t('Reason removed. The agent no longer gets told about it.') : t('Reason removed.')
  return kind === 'rule' ? t('Reason saved. The agent is told why.') : t('Reason saved.')
}

export type RefreshedTone = 'off' | 'on' | 'edit'
export interface RefreshedLine {
  id: string
  title: string
  change: ExperienceRefreshedItem['change']
  tone: RefreshedTone
  /** "Stopped following it (you retired it)" … */
  label: string
  /** Undo while the lesson is still retired and undoable */
  canUndo: boolean
}
const REFRESH_LABEL: Record<ExperienceRefreshedItem['change'], string> = {
  retired: 'Stopped following it (retired)',
  deleted: 'Stopped following it (deleted)',
  removed: 'Stopped following it (no longer applies here)',
  edited: 'Follows the edited text',
  approved: 'Now follows it (approved)',
}
/** the chat row after the lessons changed mid-turn; Undo is offered for retires while the store still allows it */
export function refreshedLines(items: ExperienceRefreshedItem[], live?: Pick<ExperienceResponse, 'items'>): RefreshedLine[] {
  return items.map((r) => {
    const now = live?.items.find((i) => i.id === r.id)
    const tone: RefreshedTone = r.change === 'approved' ? 'on' : r.change === 'edited' ? 'edit' : 'off'
    const canUndo = r.change === 'retired' && !!now && now.status === 'retired' && !!now.canUndo
    return { id: r.id, title: r.title, change: r.change, tone, label: t(REFRESH_LABEL[r.change]), canUndo }
  })
}
/** the row's heading */
export const refreshedHead = (n: number) => tn(n, 'Lesson changed while the agent worked', 'Lessons changed while the agent worked')

/** changes whenever a chat's "lessons changed while working" rows change (so the app re-reads the lessons) */
export function experienceRefreshKey(items: ReadonlyArray<{ kind: string; id: string; items?: unknown }>): string {
  const parts: string[] = []
  for (const it of items)
    if (it.kind === 'experience-refreshed') parts.push(`${it.id}=${((it.items ?? []) as ExperienceRefreshedItem[]).map((x) => `${x.id}:${x.change}`).join(',')}`)
  return parts.join(';')
}

/**
 * BL-238: changes whenever the chat shows a different set of lesson chips (a reopened chat gets fresh chip ids), so the
 * chips are matched against the lessons as they are now — e.g. one approved from the phone since the turn ended
 */
export function experienceChipsKey(items: ReadonlyArray<{ kind: string; id: string }>): string {
  const parts: string[] = []
  // BL-242: saved "retired automatically" rows also say whether the lesson is back in use or deleted since
  for (const it of items) if (it.kind === 'experience' || it.kind === 'experience-retired') parts.push(it.id)
  return parts.join(';')
}
