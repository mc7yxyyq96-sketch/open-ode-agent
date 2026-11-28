/**
 * PS-a 预设: a named set of chat settings — model, permission mode, custom instructions, which tool groups are on and
 * the reasoning effort — that a new chat picks in one click and a running chat switches to after seeing what changes.
 *
 * Safety (stricter than the agents / modes / profiles of the tools we compare with):
 * - a preset never carries a dangerous switch: Full access, Auto-review (BL-270c), the sandbox,
 *   permission rules, external agents… are dropped on save, on load and on apply; only you turn them on, separately;
 * - tool groups can only switch tools OFF: a preset never adds a tool the chat does not already have;
 * - a project file (`<project>/.ode/presets.json`) only tightens: its presets can't ask for a looser mode than
 *   "ask before edits" (or the preset they override), can't turn a tool group back on, can't pick the model or the
 *   effort, and its `ceiling` caps every preset used in that project;
 * - switching is planned first (`planPreset`): the plan lists every change (tighter / looser) and what was refused,
 *   and the server only applies a plan the client has shown (its `key`).
 *
 * Built-ins reuse the sub-agent briefs of roles.ts (review / build) and the coding model of BL-MODE-6.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { matchToolName } from '../permission/rules'
import type { PermissionMode } from '../permission/engine'
import { THINKING_LEVELS, type ThinkingLevel } from '../provider/vendors'
import { BUILTIN_ROLES, ROLE_SHELL_TOOLS } from './roles'

/** modes a preset may carry; Full access is never one of them */
export const PRESET_MODES = ['plan', 'default', 'acceptEdits', 'auto'] as const
export type PresetMode = (typeof PRESET_MODES)[number]
const RANK: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2, auto: 3, fullAccess: 4 }
/** how much a mode lets the agent do on its own (plan 0 … fullAccess 4) */
export const presetModeRank = (m: PermissionMode): number => RANK[m] ?? 1
/** the looser mode a project file may ask for */
export const PROJECT_MAX_MODE: PresetMode = 'default'
const LEVELS: readonly ThinkingLevel[] = THINKING_LEVELS

/** tool groups a preset can switch off (anything not listed stays as the chat has it) */
export const PRESET_TOOL_GROUPS = [
  { id: 'edit', label: 'Edit files', patterns: ['Write', 'Edit', 'ApplyPatch', 'RenameSymbol', 'MoveFile', 'WritePage'] },
  { id: 'shell', label: 'Run commands', patterns: [...ROLE_SHELL_TOOLS, 'Terminal'] },
  { id: 'web', label: 'Web and browser', patterns: ['WebFetch', 'WebSearch', 'browser_*'] },
  { id: 'mcp', label: 'MCP and connectors', patterns: ['mcp__*'] },
  { id: 'agents', label: 'Sub-agents', patterns: ['Task', 'Split', 'HelperStatus', 'SteerHelper', 'StopHelper'] },
] as const
export type PresetToolGroup = (typeof PRESET_TOOL_GROUPS)[number]['id']
const GROUP_IDS = PRESET_TOOL_GROUPS.map((g) => g.id) as readonly string[]

export const PRESET_NAME_MAX = 40
export const PRESET_DESCRIPTION_MAX = 200
export const PRESET_INSTRUCTIONS_MAX = 4000
export const USER_PRESETS_MAX = 50

export interface ChatPreset {
  /** built-ins: review / code / docs; user and project presets: their name */
  id: string
  name: string
  description?: string
  /** "provider/model"; unset = keep the chat's model */
  model?: string
  /** BL-MODE-6: use the provider's strong coding model (when it has one) instead of a fixed model */
  codingModel?: boolean
  mode?: PresetMode
  thinking?: ThinkingLevel
  /** added to the system prompt of the chat while the preset is on */
  instructions?: string
  /** tool groups switched off */
  toolsOff?: PresetToolGroup[]
  source: 'builtin' | 'user' | 'project'
  /** built-ins can't be changed or deleted (save a copy under another name) */
  readOnly?: boolean
  /** what a project file was not allowed to set */
  notes?: string[]
}

/** the preset as recorded on a chat (a snapshot: editing or deleting the preset later doesn't change the chat) */
export interface SessionPreset {
  id: string
  name: string
  source: ChatPreset['source']
  instructions?: string
  toolsOff?: PresetToolGroup[]
  at: string
}

/** a project's cap for every preset used in it */
export interface PresetCeiling {
  maxMode?: PresetMode
  toolsOff?: PresetToolGroup[]
}

export interface DroppedKey {
  key: string
  reason: string
}

/** keys that turn on something dangerous: never part of a preset, whoever wrote it */
export const PRESET_FORBIDDEN_KEYS: Record<string, string> = {
  autoReview: 'Auto-review is turned on only by you, in your own settings (~/.ode/settings.json)',
  autoReviewModel: 'the Auto-review model is picked only by you, in your own settings (~/.ode/settings.json)', // BL-270e
  fullAccess: 'Full access is turned on only by you, with its own risk switch',
  sandbox: 'the sandbox is set only in your own settings',
  permissions: 'permission rules are set only in the Permissions panel',
  allow: 'permission rules are set only in the Permissions panel',
  allowedTools: 'permission rules are set only in the Permissions panel',
  network: 'network access is set only in your own settings',
  hooks: 'hooks are set only in settings files',
  mcpServers: 'MCP servers are set only in settings files',
  riskSwitches: 'risk switches are turned on only by you',
}
const KNOWN = new Set(['id', 'name', 'description', 'model', 'codingModel', 'mode', 'thinking', 'instructions', 'toolsOff', 'tools'])

const reviewBrief = BUILTIN_ROLES.find((r) => r.name === 'review')!.prompt
const buildBrief = BUILTIN_ROLES.find((r) => r.name === 'build')!.prompt

/** 只读审查 / 写代码 / 写文档 (names are translated by the apps) */
export const BUILTIN_PRESETS: ChatPreset[] = [
  {
    id: 'review',
    name: 'Read-only review',
    description: 'Plan mode, no file edits: reads the change and reports problems by severity.',
    mode: 'plan',
    thinking: 'high',
    toolsOff: ['edit'],
    instructions: `${reviewBrief.replace(/^Your job is to review code\./, 'In this chat your job is to review code.')} Read-only commands only.`,
    source: 'builtin',
    readOnly: true,
  },
  {
    id: 'code',
    name: 'Coding',
    description: 'The strong coding model, asks before edits, all tools the chat has.',
    codingModel: true,
    mode: 'default',
    thinking: 'high',
    toolsOff: [],
    instructions: buildBrief.replace(/^Your job is to implement the change you were given/, 'In this chat your job is to implement what you are asked'),
    source: 'builtin',
    readOnly: true,
  },
  {
    id: 'docs',
    name: 'Docs',
    description: 'Writes and edits documentation; no commands, asks before edits.',
    mode: 'default',
    thinking: 'medium',
    toolsOff: ['shell', 'agents'],
    instructions:
      'In this chat your job is writing documentation. Read the code and the existing docs before you write, match their tone and terms, prefer short sections with examples that work, and keep changes to documentation files unless asked. Say what you changed and what you could not verify.',
    source: 'builtin',
    readOnly: true,
  },
]

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()

/** check a preset written by a person or a file; anything that isn't a plain preset field is dropped and named */
export function sanitizePreset(raw: unknown, source: ChatPreset['source'] = 'user'): { preset?: ChatPreset; dropped: DroppedKey[]; error?: string } {
  const dropped: DroppedKey[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { dropped, error: 'a preset must be an object' }
  const r = raw as Record<string, unknown>
  for (const k of Object.keys(r)) {
    if (PRESET_FORBIDDEN_KEYS[k]) dropped.push({ key: k, reason: PRESET_FORBIDDEN_KEYS[k]! })
    else if (!KNOWN.has(k)) dropped.push({ key: k, reason: 'not a preset setting' })
  }
  const name = typeof r.name === 'string' ? clean(r.name) : ''
  if (!name) return { dropped, error: 'a preset needs a name' }
  if (name.length > PRESET_NAME_MAX) return { dropped, error: `a preset name can be at most ${PRESET_NAME_MAX} characters` }
  const p: ChatPreset = { id: name, name, source }
  if (typeof r.description === 'string' && clean(r.description)) p.description = clean(r.description).slice(0, PRESET_DESCRIPTION_MAX)
  if (r.model !== undefined && r.model !== null && r.model !== '') {
    if (typeof r.model === 'string' && /^[\w.:-]+\/\S.{0,199}$/.test(r.model.trim())) p.model = r.model.trim()
    else dropped.push({ key: 'model', reason: 'a model is written "provider/model"' })
  }
  if (r.codingModel === true && !p.model) p.codingModel = true
  if (r.mode !== undefined && r.mode !== null) {
    if (r.mode === 'fullAccess') dropped.push({ key: 'mode', reason: PRESET_FORBIDDEN_KEYS.fullAccess! })
    else if ((PRESET_MODES as readonly unknown[]).includes(r.mode)) p.mode = r.mode as PresetMode
    else dropped.push({ key: 'mode', reason: `not a mode: ${String(r.mode).slice(0, 20)}` })
  }
  if (r.thinking !== undefined && r.thinking !== null) {
    if ((LEVELS as unknown[]).includes(r.thinking)) p.thinking = r.thinking as ThinkingLevel
    else dropped.push({ key: 'thinking', reason: 'not a reasoning effort level' })
  }
  if (typeof r.instructions === 'string' && r.instructions.trim()) {
    const t = r.instructions.replace(/\r\n/g, '\n').trim()
    if (t.length > PRESET_INSTRUCTIONS_MAX) return { dropped, error: `instructions can be at most ${PRESET_INSTRUCTIONS_MAX} characters` }
    p.instructions = t
  }
  const off = Array.isArray(r.toolsOff) ? r.toolsOff : []
  const unknown = off.filter((g) => typeof g !== 'string' || !GROUP_IDS.includes(g))
  if (unknown.length) dropped.push({ key: 'toolsOff', reason: `not a tool group: ${unknown.map(String).join(', ').slice(0, 60)}` })
  p.toolsOff = sortGroups(off.filter((g): g is PresetToolGroup => typeof g === 'string' && GROUP_IDS.includes(g)))
  if (r.tools !== undefined) dropped.push({ key: 'tools', reason: 'a preset can only switch tool groups off (toolsOff); it never adds tools' })
  return { preset: p, dropped }
}

const sortGroups = (g: readonly string[]): PresetToolGroup[] => GROUP_IDS.filter((id) => g.includes(id)) as PresetToolGroup[]
const unionGroups = (...lists: Array<readonly string[] | undefined>): PresetToolGroup[] => sortGroups(lists.flatMap((l) => l ?? []))
const minMode = (a: PresetMode, b: PresetMode): PresetMode => (presetModeRank(a) <= presetModeRank(b) ? a : b)

/** a project preset, held to "only tighter": mode ≤ the preset it overrides (else ≤ ask before edits), tools never back on, no model / effort */
export function tightenProjectPreset(p: ChatPreset, base: ChatPreset | undefined): ChatPreset {
  const notes: string[] = []
  const out: ChatPreset = { ...(base ?? {}), ...p, id: base?.id ?? p.id, name: base?.name ?? p.name, source: 'project', readOnly: true }
  delete out.notes
  const want = p.mode ?? base?.mode ?? PROJECT_MAX_MODE
  const limit = base?.mode ?? PROJECT_MAX_MODE
  out.mode = minMode(want, limit)
  if (p.mode && out.mode !== p.mode) notes.push(`mode kept at ${out.mode}: a project file can only make a preset stricter`)
  if (p.model || p.codingModel) notes.push('the model is picked by you, not by a project file')
  if (p.thinking) notes.push('the reasoning effort is picked by you, not by a project file')
  if (base) {
    out.model = base.model
    out.codingModel = base.codingModel
    out.thinking = base.thinking
  } else {
    delete out.model
    delete out.codingModel
    delete out.thinking
  }
  if (!out.model) delete out.model
  if (!out.codingModel) delete out.codingModel
  if (!out.thinking) delete out.thinking
  out.toolsOff = unionGroups(base?.toolsOff, p.toolsOff)
  // a project adds to the brief; it never removes what the preset says
  out.instructions = [base?.instructions, p.instructions && p.instructions !== base?.instructions ? p.instructions : undefined].filter(Boolean).join('\n\n') || undefined
  if (!out.instructions) delete out.instructions
  if (notes.length) out.notes = notes
  return out
}

export interface LoadedPresets {
  presets: ChatPreset[]
  ceiling?: PresetCeiling
  errors: string[]
  /** keys dropped while reading the files (dangerous switches, unknown keys) */
  dropped: Array<DroppedKey & { file: string; preset?: string }>
  files: { user: string; project?: string }
}

export const userPresetsFile = (home = os.homedir()) => path.join(home, '.ode', 'presets.json')
export const projectPresetsFile = (cwd: string) => path.join(cwd, '.ode', 'presets.json')

function readJson(file: string): { json?: Record<string, unknown>; missing?: true; error?: string } {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return { missing: true }
  }
  try {
    const j = JSON.parse(text)
    return j && typeof j === 'object' && !Array.isArray(j) ? { json: j } : { error: `${file}: expected an object with "presets"` }
  } catch (e: any) {
    return { error: `${file}: ${e?.message ?? e}` }
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** find a preset by id or name (case-insensitive), or by an extra alias (the apps pass their translated names) */
export function findPreset(list: readonly ChatPreset[], key: string, aliases: Record<string, string> = BUILTIN_ALIASES): ChatPreset | undefined {
  const k = key.trim()
  if (!k) return undefined
  const byAlias = Object.entries(aliases).find(([a]) => sameName(a, k))?.[1]
  return list.find((p) => sameName(p.id, k) || sameName(p.name, k)) ?? (byAlias ? list.find((p) => p.id === byAlias) : undefined)
}
/** the Chinese names of the built-ins, so `--preset 只读审查` works in any UI language */
export const BUILTIN_ALIASES: Record<string, string> = { 只读审查: 'review', 写代码: 'code', 写文档: 'docs' }

/** built-ins, then ~/.ode/presets.json, then <cwd>/.ode/presets.json (only tighter); the project ceiling caps all of them */
export function loadChatPresets(cwd: string, home = os.homedir()): LoadedPresets {
  const errors: string[] = []
  const dropped: LoadedPresets['dropped'] = []
  const userFile = userPresetsFile(home)
  const list: ChatPreset[] = BUILTIN_PRESETS.map((p) => ({ ...p }))
  const u = readJson(userFile)
  if (u.error) errors.push(u.error)
  for (const raw of Array.isArray(u.json?.presets) ? (u.json!.presets as unknown[]).slice(0, USER_PRESETS_MAX) : []) {
    const r = sanitizePreset(raw, 'user')
    for (const d of r.dropped) dropped.push({ ...d, file: userFile, ...(r.preset ? { preset: r.preset.name } : {}) })
    if (!r.preset) {
      errors.push(`${userFile}: ${r.error}`)
      continue
    }
    if (findPreset(list, r.preset.name)?.source === 'builtin') {
      errors.push(`${userFile}: "${r.preset.name}" is a built-in preset's name; save yours under another name`)
      continue
    }
    const i = list.findIndex((p) => sameName(p.id, r.preset!.id))
    if (i >= 0) list[i] = r.preset
    else list.push(r.preset)
  }
  let ceiling: PresetCeiling | undefined
  const projFile = projectPresetsFile(cwd)
  const isProject = path.resolve(projFile) !== path.resolve(userFile)
  if (isProject) {
    const pj = readJson(projFile)
    if (pj.error) errors.push(pj.error)
    const c = pj.json?.ceiling
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      const cc = c as Record<string, unknown>
      ceiling = {}
      if ((PRESET_MODES as readonly unknown[]).includes(cc.maxMode)) ceiling.maxMode = cc.maxMode as PresetMode
      if (Array.isArray(cc.toolsOff)) ceiling.toolsOff = sortGroups(cc.toolsOff.filter((g): g is string => typeof g === 'string'))
      for (const k of Object.keys(cc)) if (k !== 'maxMode' && k !== 'toolsOff') dropped.push({ key: `ceiling.${k}`, reason: PRESET_FORBIDDEN_KEYS[k] ?? 'a ceiling has only maxMode and toolsOff', file: projFile })
      if (!ceiling.maxMode && !ceiling.toolsOff?.length) ceiling = undefined
    }
    for (const raw of Array.isArray(pj.json?.presets) ? (pj.json!.presets as unknown[]).slice(0, USER_PRESETS_MAX) : []) {
      const r = sanitizePreset(raw, 'project')
      for (const d of r.dropped) dropped.push({ ...d, file: projFile, ...(r.preset ? { preset: r.preset.name } : {}) })
      if (!r.preset) {
        errors.push(`${projFile}: ${r.error}`)
        continue
      }
      const base = findPreset(list, r.preset.name)
      const t = tightenProjectPreset(r.preset, base)
      const i = base ? list.indexOf(base) : -1
      if (i >= 0) list[i] = t
      else list.push(t)
    }
  }
  return { presets: list, ...(ceiling ? { ceiling } : {}), errors, dropped, files: { user: userFile, ...(isProject ? { project: projFile } : {}) } }
}

function writeUserPresets(home: string, presets: ChatPreset[]) {
  const file = userPresetsFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const prev = readJson(file).json ?? {}
  const body = { ...prev, presets: presets.map(({ source: _s, readOnly: _r, notes: _n, id: _i, ...p }) => p) }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function readUserPresets(home: string): ChatPreset[] {
  const j = readJson(userPresetsFile(home))
  if (j.error) throw new Error(j.error)
  return (Array.isArray(j.json?.presets) ? (j.json!.presets as unknown[]) : []).flatMap((raw) => sanitizePreset(raw, 'user').preset ?? [])
}

/** save (or replace, same name) one of your presets in ~/.ode/presets.json; dangerous keys are dropped and named */
export function saveUserPreset(home: string, raw: unknown): { preset: ChatPreset; dropped: DroppedKey[]; replaced: boolean } | { error: string; code: 'invalid' | 'builtin' | 'full' } {
  const r = sanitizePreset(raw, 'user')
  if (!r.preset) return { error: r.error ?? 'not a preset', code: 'invalid' }
  if (findPreset(BUILTIN_PRESETS, r.preset.name)) return { error: `"${r.preset.name}" is a built-in preset; save yours under another name`, code: 'builtin' }
  const mine = readUserPresets(home)
  const i = mine.findIndex((p) => sameName(p.name, r.preset!.name))
  if (i < 0 && mine.length >= USER_PRESETS_MAX) return { error: `at most ${USER_PRESETS_MAX} presets`, code: 'full' }
  if (i >= 0) mine[i] = r.preset
  else mine.push(r.preset)
  writeUserPresets(home, mine)
  return { preset: r.preset, dropped: r.dropped, replaced: i >= 0 }
}

/** delete one of your presets (built-ins and project presets can't be deleted here) */
export function deleteUserPreset(home: string, name: string): boolean {
  const mine = readUserPresets(home)
  const next = mine.filter((p) => !sameName(p.name, name))
  if (next.length === mine.length) return false
  writeUserPresets(home, next)
  return true
}

/** what a chat runs with now (the parts a preset can set) */
export interface ChatSettingsNow {
  /** "provider/model" */
  model: string
  mode: PermissionMode
  thinking?: ThinkingLevel
  instructions?: string
  toolsOff?: readonly string[]
  /** the preset on now (its id) */
  preset?: string
}

/** 「存为预设」: the chat's settings as a preset; Full access is not saved (and Auto-review is never part of a chat's settings) */
export function presetFromChat(now: ChatSettingsNow, name: string, description?: string): { raw: Record<string, unknown>; dropped: DroppedKey[] } {
  const dropped: DroppedKey[] = []
  const raw: Record<string, unknown> = { name, model: now.model }
  if (description) raw.description = description
  if (now.mode === 'fullAccess') dropped.push({ key: 'mode', reason: PRESET_FORBIDDEN_KEYS.fullAccess! })
  else raw.mode = now.mode
  if (now.thinking) raw.thinking = now.thinking
  if (now.instructions) raw.instructions = now.instructions
  raw.toolsOff = sortGroups(now.toolsOff ?? [])
  return { raw, dropped }
}

export interface PresetChange {
  field: 'model' | 'mode' | 'thinking' | 'instructions' | 'tools'
  from: string
  to: string
  /** tighter = the agent can do less on its own; looser = more (still never past what you turned on yourself) */
  effect: 'tighter' | 'looser' | 'change'
}

export interface PresetBlocked {
  field: string
  reason: string
}

export interface PresetPlanCtx {
  ceiling?: PresetCeiling
  /** is "provider/model" usable here */
  hasModel?: (model: string) => boolean
  /** BL-MODE-6: the provider's coding model */
  codingModel?: (provider: string) => string | undefined
  /** effort levels the model accepts (unset = any) */
  levels?: (model: string) => readonly ThinkingLevel[] | undefined
}

export interface PresetPlan {
  preset: { id: string; name: string; source: ChatPreset['source'] }
  changes: PresetChange[]
  blocked: PresetBlocked[]
  next: ChatSettingsNow
  /** the session PATCH for mode / model / effort (null thinking = provider default) */
  patch: { mode?: PermissionMode; provider?: string; model?: string; thinking?: ThinkingLevel | null }
  record: Omit<SessionPreset, 'at'>
  /** the client sends this back to apply exactly the plan it showed */
  key: string
}

const groupList = (g: readonly string[] | undefined) => (g?.length ? sortGroups(g).join(',') : '')
const snippet = (s: string | undefined) => (s ? (s.length > 80 ? s.slice(0, 77) + '…' : s) : '')

/** what switching `now` to `preset` changes, what is refused and why (nothing is changed here) */
export function planPreset(now: ChatSettingsNow, preset: ChatPreset, ctx: PresetPlanCtx = {}): PresetPlan {
  const blocked: PresetBlocked[] = []
  // mode: never Full access, never past the project ceiling
  let mode: PermissionMode = preset.mode ?? (now.mode === 'fullAccess' ? 'auto' : now.mode)
  if (!preset.mode && now.mode === 'fullAccess') blocked.push({ field: 'mode', reason: 'Full access does not stay on through a preset switch; turn it on again yourself' })
  if (ctx.ceiling?.maxMode && presetModeRank(mode) > presetModeRank(ctx.ceiling.maxMode)) {
    blocked.push({ field: 'mode', reason: `this project caps presets at ${ctx.ceiling.maxMode}` })
    mode = ctx.ceiling.maxMode
  }
  // model
  let model = now.model
  const provider = now.model.slice(0, now.model.indexOf('/'))
  const want = preset.model ?? (preset.codingModel ? ((m) => (m ? `${provider}/${m}` : undefined))(ctx.codingModel?.(provider)) : undefined)
  if (want && want !== now.model) {
    if (ctx.hasModel && !ctx.hasModel(want)) blocked.push({ field: 'model', reason: `${want} is not available here; the chat keeps its model` })
    else model = want
  }
  // effort
  let thinking = now.thinking
  if (preset.thinking && preset.thinking !== now.thinking) {
    const lv = ctx.levels?.(model)
    if (lv && !lv.includes(preset.thinking)) blocked.push({ field: 'thinking', reason: `${model} has no ${preset.thinking} effort; it stays as it is` })
    else thinking = preset.thinking
  } else if (model !== now.model && thinking) {
    const lv = ctx.levels?.(model)
    if (lv && !lv.includes(thinking)) thinking = undefined
  }
  const instructions = preset.instructions
  const toolsOff = unionGroups(preset.toolsOff, ctx.ceiling?.toolsOff)
  if (ctx.ceiling?.toolsOff?.some((g) => !preset.toolsOff?.includes(g as PresetToolGroup))) blocked.push({ field: 'tools', reason: `this project keeps ${groupList(ctx.ceiling.toolsOff)} off` })

  const changes: PresetChange[] = []
  if (mode !== now.mode) changes.push({ field: 'mode', from: now.mode, to: mode, effect: presetModeRank(mode) < presetModeRank(now.mode) ? 'tighter' : 'looser' })
  if (model !== now.model) changes.push({ field: 'model', from: now.model, to: model, effect: 'change' })
  if ((thinking ?? '') !== (now.thinking ?? '')) changes.push({ field: 'thinking', from: now.thinking ?? '', to: thinking ?? '', effect: 'change' })
  if ((instructions ?? '') !== (now.instructions ?? '')) changes.push({ field: 'instructions', from: snippet(now.instructions), to: snippet(instructions), effect: 'change' })
  const before = sortGroups(now.toolsOff ?? [])
  if (groupList(before) !== groupList(toolsOff)) {
    const offMore = toolsOff.some((g) => !before.includes(g))
    const onMore = before.some((g) => !toolsOff.includes(g))
    changes.push({ field: 'tools', from: groupList(before), to: groupList(toolsOff), effect: offMore && !onMore ? 'tighter' : onMore && !offMore ? 'looser' : 'change' })
  }
  const patch: PresetPlan['patch'] = {}
  if (mode !== now.mode) patch.mode = mode
  if (model !== now.model) {
    patch.provider = model.slice(0, model.indexOf('/'))
    patch.model = model.slice(model.indexOf('/') + 1)
  }
  if ((thinking ?? '') !== (now.thinking ?? '')) patch.thinking = thinking ?? null
  const record: PresetPlan['record'] = { id: preset.id, name: preset.name, source: preset.source, ...(instructions ? { instructions } : {}), ...(toolsOff.length ? { toolsOff } : {}) }
  const next: ChatSettingsNow = { model, mode, ...(thinking ? { thinking } : {}), ...(instructions ? { instructions } : {}), toolsOff, preset: preset.id }
  const key = createHash('sha256').update(JSON.stringify([now.model, now.mode, now.thinking ?? '', now.instructions ?? '', groupList(now.toolsOff), now.preset ?? '', preset.id, record, patch])).digest('hex').slice(0, 16)
  return { preset: { id: preset.id, name: preset.name, source: preset.source }, changes, blocked, next, patch, record, key }
}

/** the tool filter for a chat with these groups off (unset / empty = no filter) */
export function presetToolAllow(toolsOff: readonly string[] | undefined): ((name: string) => boolean) | undefined {
  const off = PRESET_TOOL_GROUPS.filter((g) => toolsOff?.includes(g.id)).flatMap((g) => [...g.patterns])
  if (!off.length) return undefined
  return (name: string) => !off.some((p) => matchToolName(p, name))
}

/** the system-prompt text for a chat's preset (instructions under a heading the model can tell apart) */
export function presetSystemText(p: Pick<SessionPreset, 'name' | 'instructions'> | undefined): string | undefined {
  if (!p?.instructions?.trim()) return undefined
  return `# Preset: ${p.name}\nThe user picked this preset for the chat. Follow these instructions unless the user asks otherwise:\n${p.instructions.trim()}`
}
