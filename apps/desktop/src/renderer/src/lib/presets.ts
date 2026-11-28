// PS-a 预设 on the desktop: one small store (is the panel open, for which chat, on which tab) so the panel opens from
// the palette, `/preset` and nothing else in App.tsx, plus the pure helpers the panel and tests use.
import type { ChatPreset, ChatSettingsNow, PresetChange, PresetToolGroup } from '@ode/server'
import { t } from '../i18n'

export type PresetsTab = 'pick' | 'save'
export interface PresetsUi {
  open: boolean
  tab: PresetsTab
  sessionId?: string
  cwd?: string
  /** preselect this preset (from `/preset <name>`) */
  pick?: string
}
let state: PresetsUi = { open: false, tab: 'pick' }
const subs = new Set<() => void>()
const set = (patch: Partial<PresetsUi>) => {
  state = { ...state, ...patch }
  for (const f of subs) f()
}
export const presetsUi = {
  get: () => state,
  subscribe(f: () => void) {
    subs.add(f)
    return () => void subs.delete(f)
  },
}
export const openPresets = (o: { sessionId?: string; cwd?: string; tab?: PresetsTab; pick?: string } = {}) => set({ open: true, tab: o.tab ?? 'pick', sessionId: o.sessionId, cwd: o.cwd, pick: o.pick })
export const closePresets = () => set({ open: false, pick: undefined })
export const setPresetsTab = (tab: PresetsTab) => set({ tab })

const BUILTIN_NAME: Record<string, string> = { review: 'Read-only review', code: 'Coding', docs: 'Docs' }
const BUILTIN_DESC: Record<string, string> = {
  review: 'Plan mode, no file edits: reads the change and reports problems by severity.',
  code: 'The strong coding model, asks before edits, all tools the chat has.',
  docs: 'Writes and edits documentation; no commands, asks before edits.',
}
/** a preset's name in the UI language (built-ins are translated; yours stay as you wrote them) */
const BUILTIN_LABEL: Record<string, string> = { review: 'Read-only review', code: 'Write code', docs: 'Write docs' }
export const presetName = (p: Pick<ChatPreset, 'id' | 'name' | 'source'>) => (p.source !== 'user' && BUILTIN_NAME[p.id] && p.name === BUILTIN_NAME[p.id] ? t(BUILTIN_LABEL[p.id]!) : p.name)
export const presetDesc = (p: Pick<ChatPreset, 'id' | 'description' | 'source'>) => (p.source === 'builtin' && BUILTIN_DESC[p.id] ? t(BUILTIN_DESC[p.id]!) : (p.description ?? ''))

const MODE: Record<string, string> = { default: 'Ask', plan: 'Plan', acceptEdits: 'Accept edits', auto: 'Auto', fullAccess: 'Full access' }
const LEVEL: Record<string, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
const GROUP: Record<PresetToolGroup, string> = { edit: 'Edit files', shell: 'Run commands', web: 'Web and browser', mcp: 'MCP and connectors', agents: 'Sub-agents' }
export const TOOL_GROUPS: PresetToolGroup[] = ['edit', 'shell', 'web', 'mcp', 'agents']
export const modeText = (m: string | undefined) => (m ? t(MODE[m] ?? m) : '')
export const levelText = (l: string | undefined) => (l ? t(LEVEL[l] ?? l) : t('Model default'))
export const groupText = (g: string) => t(GROUP[g as PresetToolGroup] ?? g)
const modelText = (m: string | undefined) => (m ? m.slice(m.indexOf('/') + 1) : '')
const groupsText = (g: string) => (g ? g.split(',').map(groupText).join('、') : t('none'))

/** one line under a preset's name: 模式 · 模型 · 强度 · 关掉的工具 */
export function presetSummary(p: ChatPreset): string {
  return [
    p.mode ? modeText(p.mode) : t('mode unchanged'),
    p.model ? modelText(p.model) : p.codingModel ? t('coding model') : '',
    p.thinking ? t('effort {level}', { level: levelText(p.thinking) }) : '',
    p.toolsOff?.length ? t('off: {groups}', { groups: p.toolsOff.map(groupText).join('、') }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

const FIELD: Record<PresetChange['field'], string> = { model: 'Model', mode: 'Mode', thinking: 'Reasoning effort', instructions: 'Custom instructions', tools: 'Tools off' }
/** a diff row for the panel: what, from → to, and whether the agent can do more or less on its own afterwards */
export function changeRow(c: PresetChange): { label: string; from: string; to: string; effect: PresetChange['effect']; badge: string } {
  const fmt = (v: string) => (c.field === 'mode' ? modeText(v) : c.field === 'thinking' ? levelText(v || undefined) : c.field === 'tools' ? groupsText(v) : c.field === 'model' ? modelText(v) : v || t('none'))
  return { label: t(FIELD[c.field]), from: fmt(c.from), to: fmt(c.to), effect: c.effect, badge: c.effect === 'tighter' ? t('stricter') : c.effect === 'looser' ? t('looser') : '' }
}

/** the settings 「存为预设」 will save (Full access is never saved; Auto-review is not a chat setting) */
export function saveSummary(now: ChatSettingsNow | undefined): { rows: Array<[string, string]>; dropped: string[] } {
  if (!now) return { rows: [], dropped: [] }
  const rows: Array<[string, string]> = [
    [t('Model'), modelText(now.model)],
    [t('Mode'), now.mode === 'fullAccess' ? t('not saved') : modeText(now.mode)],
    [t('Reasoning effort'), levelText(now.thinking)],
  ]
  return { rows, dropped: now.mode === 'fullAccess' ? [t('Full access is never saved in a preset: you turn it on yourself, each time.')] : [] }
}

/** the list in display order: built-ins, yours, the project's */
export function groupedPresets(list: ChatPreset[]): Array<{ source: ChatPreset['source']; label: string; items: ChatPreset[] }> {
  const label = { builtin: t('Built-in'), user: t('Yours'), project: t('This project') }
  return (['builtin', 'user', 'project'] as const).map((s) => ({ source: s, label: label[s], items: list.filter((p) => p.source === s) })).filter((g) => g.items.length)
}

/** the server's English reasons (blocked switches, project notes) in the UI language */
const REASONS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/^Full access does not stay on through a preset switch/, () => t('Full access does not stay on through a preset switch; turn it on again yourself.')],
  [/^this project caps presets at (\w+)$/, (m) => t('This project caps presets at {mode}.', { mode: modeText(m[1]) })],
  [/^(.+) is not available here; the chat keeps its model$/, (m) => t('{model} is not available here; the chat keeps its model.', { model: modelText(m[1]) })],
  [/^(.+) has no (\w+) effort; it stays as it is$/, (m) => t('{model} has no “{level}” effort; it stays as it is.', { model: modelText(m[1]), level: levelText(m[2]) })],
  [/^this project keeps (.+) off$/, (m) => t('This project keeps {groups} off.', { groups: m[1]!.split(/,\s*/).map(groupText).join('、') })],
  [/^mode kept at (\w+): a project file can only make a preset stricter$/, (m) => t('Mode kept at {mode}: a project file can only make a preset stricter.', { mode: modeText(m[1]) })],
  [/^the model is picked by you, not by a project file$/, () => t('The model is picked by you, not by a project file.')],
  [/^the reasoning effort is picked by you, not by a project file$/, () => t('The reasoning effort is picked by you, not by a project file.')],
]
export function reasonText(r: string): string {
  for (const [re, f] of REASONS) {
    const m = re.exec(r)
    if (m) return f(m)
  }
  return r
}
