// BL-080d: which installed plugins one session loads (pure, tested). The server keeps the pick in the
// session meta: `undefined` = every enabled plugin (also ones installed later), `[]` = none, else those names.
import type { PluginSummary, PluginsResponse } from '@ode/server'
import { t as tr, tn } from '../i18n'
import { PLURAL_FORMS } from './extensions'

/** `null` = every enabled plugin (no explicit pick) */
export type PluginPick = string[] | null

export interface PickRow {
  name: string
  version: string
  description: string
  /** loads in this session */
  on: boolean
  /** can load at all here (enabled, intact, not switched off for this workspace) */
  available: boolean
  /** why it can't load ("Off in Extensions", "Off in this workspace", "Files changed since install") */
  reason?: string
  /** "2 skills · 1 command · 1 agent" */
  facts: string
}

const plural = (n: number, w: keyof typeof PLURAL_FORMS) => tn(n, PLURAL_FORMS[w][0], PLURAL_FORMS[w][1])

export function pluginFacts(p: Pick<PluginSummary, 'skills' | 'commands' | 'agents' | 'mcpServers'>) {
  const f = [[p.skills.length, 'skill'], [p.commands.length, 'command'], [p.agents.length, 'agent'], [p.mcpServers.length, 'MCP server']] as const
  return f.filter(([n]) => n > 0).map(([n, w]) => plural(n, w)).join(' · ') || tr('Nothing to load')
}

/** the server's skip reason, worded for the picker */
export function reasonLabel(r: string) {
  if (r === 'disabled') return tr('Off in Extensions')
  if (r === 'off in this workspace') return tr('Off in this workspace')
  if (/modified|changed/i.test(r)) return tr('Files changed since install')
  if (/missing/i.test(r)) return tr('Install folder missing')
  return r.charAt(0).toUpperCase() + r.slice(1)
}

/**
 * Rows for the picker, from `GET /api/plugins?cwd=` (which plugins the workspace loads by default) and the
 * session's pick. Available plugins first, each group by name.
 */
export function pickRows(res: Pick<PluginsResponse, 'installed' | 'loaded' | 'skipped'>, pick: PluginPick): PickRow[] {
  const loaded = new Set(res.loaded ?? res.installed.filter((p) => p.status === 'enabled').map((p) => p.name))
  const skip = new Map((res.skipped ?? []).map((s) => [s.name, s.reason]))
  return res.installed
    .map((p): PickRow => {
      const available = loaded.has(p.name)
      const why = available ? undefined : (skip.get(p.name) ?? (p.status === 'enabled' ? undefined : p.problem ?? p.status))
      return {
        name: p.name,
        version: p.version,
        description: p.description,
        available,
        on: available && (pick === null || pick.includes(p.name)),
        ...(why ? { reason: reasonLabel(why) } : {}),
        facts: pluginFacts(p),
      }
    })
    .sort((a, b) => Number(b.available) - Number(a.available) || a.name.localeCompare(b.name))
}

/** Turn one plugin on/off. Picking every available plugin goes back to `null` (follow the workspace). */
export function togglePick(rows: PickRow[], pick: PluginPick, name: string): PluginPick {
  const avail = rows.filter((r) => r.available).map((r) => r.name)
  if (!avail.includes(name)) return pick
  const cur = new Set(pick ?? avail)
  if (cur.has(name)) cur.delete(name)
  else cur.add(name)
  return normalizePick(rows, [...cur])
}

/** keep only available names (sorted); all of them → null */
export function normalizePick(rows: PickRow[], pick: PluginPick): PluginPick {
  if (pick === null) return null
  const avail = rows.filter((r) => r.available).map((r) => r.name)
  const kept = avail.filter((n) => pick.includes(n))
  return avail.length > 0 && kept.length === avail.length ? null : kept
}

export const samePick = (a: PluginPick | undefined, b: PluginPick | undefined) =>
  (a ?? null) === null ? (b ?? null) === null : (b ?? null) !== null && [...a!].sort().join('\n') === [...b!].sort().join('\n')

/** Header chip: hidden when nothing is installed. */
export function pickChip(rows: PickRow[], pick: PluginPick): { label: string; short: string; title: string; narrowed: boolean } | null {
  if (!rows.length) return null
  const avail = rows.filter((r) => r.available)
  const on = rows.filter((r) => r.on)
  const names = on.map((r) => r.name).join(', ')
  if (!avail.length) return { label: tr('Plugins off'), short: '0', title: tr('No installed plugin is turned on. Turn them on in Extensions.'), narrowed: false }
  if (pick === null) return { label: tn(avail.length, '{n} plugin', '{n} plugins'), short: String(avail.length), title: tr('Every enabled plugin loads: {names}', { names }), narrowed: false }
  if (!on.length) return { label: tr('No plugins'), short: '0', title: tr('This session loads no plugins'), narrowed: true }
  return { label: tr('{on} of {n} plugins', { on: on.length, n: avail.length }), short: `${on.length}/${avail.length}`, title: tr('This session loads {names}', { names }), narrowed: true }
}

/** What a change does, for the toast after saving */
export function pickNotice(rows: PickRow[], before: PluginPick, after: PluginPick) {
  const was = new Set(rows.filter((r) => r.available && (before === null || before.includes(r.name))).map((r) => r.name))
  const now = new Set(rows.filter((r) => r.available && (after === null || after.includes(r.name))).map((r) => r.name))
  const added = [...now].filter((n) => !was.has(n))
  const removed = [...was].filter((n) => !now.has(n))
  const parts = [added.length ? tr('added {names}', { names: added.join(', ') }) : '', removed.length ? tr('removed {names}', { names: removed.join(', ') }) : ''].filter(Boolean)
  return parts.length ? tr('Plugins {changes} — applies from the next message', { changes: parts.join(tr('; ')) }) : ''
}

// --- default pick for new sessions in a folder (kept in localStorage)
export const DEFAULT_KEY = 'agent.pluginPick.v1'
type Store = Pick<Storage, 'getItem' | 'setItem'>
const readAll = (s: Store): Record<string, string[]> => {
  try {
    const v = JSON.parse(s.getItem(DEFAULT_KEY) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}
/** saved pick for new sessions in `cwd` (undefined = none saved, so every enabled plugin) */
export function defaultPick(s: Store, cwd: string): string[] | undefined {
  const v = readAll(s)[cwd]
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : undefined
}
/** save (or with null, forget) the default for `cwd` */
export function saveDefaultPick(s: Store, cwd: string, pick: PluginPick) {
  const all = readAll(s)
  if (pick === null) delete all[cwd]
  else all[cwd] = pick
  s.setItem(DEFAULT_KEY, JSON.stringify(all))
}
/** createSession `plugins` for a new session: the saved default minus plugins that were removed since */
export function newSessionPlugins(saved: string[] | undefined, installed: string[]): string[] | undefined {
  if (!saved) return undefined
  return saved.filter((n) => installed.includes(n))
}
