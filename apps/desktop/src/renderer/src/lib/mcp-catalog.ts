/** BL-383 / BL-383b / BL-383c: helpers for Extensions → MCP catalog (curated one-click MCP servers; keyed / multi-secret / workspace off / health) */
import type { McpHealthEntryView, McpPresetCheckResponse, McpPresetSecretView, McpPresetView, McpResponse } from '@ode/server'

type McpServerStatus = McpResponse['servers'][number]

export const CATALOG_CATEGORIES = ['browser', 'docs', 'web', 'memory', 'thinking', 'dev', 'time'] as const

export const CATEGORY_LABEL: Record<string, string> = {
  browser: 'Browser',
  docs: 'Docs',
  web: 'Web',
  memory: 'Memory',
  thinking: 'Thinking',
  dev: 'Developer',
  time: 'Date & time',
}

/** BL-383c: key fields on a card (`secrets` when present, else the single `secret`) */
export function presetKeyFields(p: McpPresetView): McpPresetSecretView[] {
  if (p.secrets?.length) return p.secrets
  return p.secret ? [p.secret] : []
}

/** category filter (empty = all) + free-text search over name, description, package and access */
export function filterPresets(list: McpPresetView[], category: string, q: string): McpPresetView[] {
  const needle = q.trim().toLowerCase()
  return list.filter(
    (p) =>
      (!category || p.category === category) &&
      (!needle ||
        [p.name, p.description, p.package, p.access, p.category, ...presetKeyFields(p).map((s) => s.label)].some((s) => s.toLowerCase().includes(needle))),
  )
}

export type CatalogTone = 'ok' | 'warn' | 'err' | 'off' | 'busy'
export interface CatalogStatus {
  tone: CatalogTone
  /** English text, translated by the caller */
  label: string
  vars?: Record<string, string | number>
}

/**
 * One line of status for a catalog card. Live state from the open workspace wins (connected / failed / connecting);
 * then missing key; then workspace-off; then the last Test result; then "not added". A missing runner is a warning before anything else is tried.
 */
export function catalogStatus(
  p: McpPresetView,
  o: { live?: McpServerStatus; runnerOk: boolean; check?: McpPresetCheckResponse; checking?: boolean },
): CatalogStatus {
  if (o.checking) return { tone: 'busy', label: 'Testing…' }
  if (!o.runnerOk) return { tone: 'warn', label: p.runner === 'uvx' ? 'Needs uv (uvx)' : p.runner === 'http' ? 'Needs a network' : 'Needs Node.js (npx)' }
  if (p.needsKey && !p.hasKey) return { tone: 'warn', label: 'Needs a key' }
  if (p.enabled && p.workspaceOff) return { tone: 'off', label: 'Off in this folder' }
  if (p.enabled && o.live) {
    if (o.live.status === 'connected') return { tone: 'ok', label: '{n} tools · running', vars: { n: o.live.tools.length } }
    if (o.live.status === 'failed') return { tone: 'err', label: 'Failed to start' }
    if (o.live.status === 'connecting') return { tone: 'busy', label: 'Starting…' }
  }
  if (o.check) return o.check.ok ? { tone: 'ok', label: 'Works · {n} tools · {s} s', vars: { n: o.check.tools.length, s: (o.check.ms / 1000).toFixed(1) } } : { tone: 'err', label: 'Test failed' }
  if (p.enabled) return { tone: 'ok', label: p.custom ? 'Added (edited by hand)' : 'Added' }
  return { tone: 'off', label: 'Not added' }
}

/** counts for the header line: how many are added, and how many of those run in this workspace */
export function catalogCounts(list: McpPresetView[], live: McpServerStatus[] = []): { total: number; added: number; running: number; keyed: number; workspaceOff: number } {
  const byName = new Map(live.map((s) => [s.name, s]))
  const added = list.filter((p) => p.enabled)
  return {
    total: list.length,
    added: added.length,
    running: added.filter((p) => !p.workspaceOff && byName.get(p.server)?.status === 'connected').length,
    keyed: list.filter((p) => p.needsKey).length,
    workspaceOff: added.filter((p) => p.workspaceOff).length,
  }
}

export const runnerOk = (p: McpPresetView, have: { npx: boolean; uvx: boolean }) => (p.runner === 'http' ? true : p.runner === 'uvx' ? have.uvx : have.npx)

/** BL-383b/c: vault ids for write-only key fields */
export const presetVaultIds = (p: McpPresetView) => presetKeyFields(p).map((s) => s.vaultId)

/** compact one-line summary of recent health checks (newest last → show last few) */
export function healthSummary(entries: McpHealthEntryView[] | undefined, n = 5): McpHealthEntryView[] {
  if (!entries?.length) return []
  return entries.slice(-n)
}
