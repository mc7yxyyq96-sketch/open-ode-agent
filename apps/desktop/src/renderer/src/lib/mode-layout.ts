/**
 * BL-MODE-4b: chat layout prefs (pure helpers).
 * A chat defaults to focused (ui-simple, no side panel until you open one);
 * the IDE-like workbench (chat + side panel) is one click away in the + menu.
 */
import type { PanelId } from '../ui/Panels'

export type CodingLayout = 'workbench' | 'chat'
export type ModeLayoutPrefs = {
  coding: CodingLayout
  /** remembered side panel when coding workbench is on */
  codingPanel: PanelId | null
}

export const MODE_LAYOUT_KEY = 'ode.modeLayout.v1'

export const DEFAULT_MODE_LAYOUT: ModeLayoutPrefs = {
  coding: 'chat',
  codingPanel: 'git',
}

const CODING_PANELS = new Set<string>(['plan', 'side', 'agents', 'mcp', 'skills', 'hooks', 'audit', 'git', 'file', 'search'])

export function parseModeLayout(raw: string | null): ModeLayoutPrefs {
  try {
    const o = JSON.parse(raw ?? '') as Partial<ModeLayoutPrefs>
    if (!o || typeof o !== 'object') return { ...DEFAULT_MODE_LAYOUT }
    const coding: CodingLayout = o.coding === 'workbench' || o.coding === 'chat' ? o.coding : DEFAULT_MODE_LAYOUT.coding
    const codingPanel = typeof o.codingPanel === 'string' && CODING_PANELS.has(o.codingPanel) ? (o.codingPanel as PanelId) : DEFAULT_MODE_LAYOUT.codingPanel
    return { coding, codingPanel }
  } catch {
    return { ...DEFAULT_MODE_LAYOUT }
  }
}

export function loadModeLayout(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): ModeLayoutPrefs {
  try {
    return parseModeLayout(storage?.getItem(MODE_LAYOUT_KEY) ?? null)
  } catch {
    return { ...DEFAULT_MODE_LAYOUT }
  }
}

export function saveModeLayout(prefs: ModeLayoutPrefs, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(MODE_LAYOUT_KEY, JSON.stringify(prefs))
  } catch {
    /* private mode */
  }
}

/** default side panel for a coding workbench open */
export function defaultCodingPanel(hasGit: boolean): PanelId {
  return hasGit ? 'git' : 'plan'
}

/** which panel coding should show for this layout (null = chat-only) */
export function codingPanelFor(prefs: ModeLayoutPrefs, hasGit: boolean): PanelId | null {
  if (prefs.coding !== 'workbench') return null
  const want = prefs.codingPanel && CODING_PANELS.has(prefs.codingPanel) ? prefs.codingPanel : defaultCodingPanel(hasGit)
  if (want === 'git' && !hasGit) return 'plan'
  return want
}

/** root class bits for the chat layout */
export function modeLayoutClass(prefs: ModeLayoutPrefs, panelOpen: boolean): string {
  const bits: string[] = []
  if (prefs.coding === 'workbench') bits.push('layout-workbench')
  if (prefs.coding === 'chat') bits.push('layout-chat')
  if (prefs.coding === 'workbench' && panelOpen) bits.push('layout-side')
  return bits.join(' ')
}

export function codingLayoutLabel(layout: CodingLayout): string {
  return layout === 'workbench' ? 'Side by side' : 'Chat focused'
}

/** apply a coding layout choice; remembers the panel when leaving workbench */
export function withCodingLayout(prefs: ModeLayoutPrefs, layout: CodingLayout, panel: PanelId | null): ModeLayoutPrefs {
  if (layout === 'workbench') {
    return { ...prefs, coding: 'workbench', codingPanel: panel && CODING_PANELS.has(panel) ? panel : prefs.codingPanel ?? defaultCodingPanel(true) }
  }
  return { ...prefs, coding: 'chat', ...(panel && CODING_PANELS.has(panel) ? { codingPanel: panel } : {}) }
}

/** user opened/closed a coding panel — keep workbench in sync */
export function withCodingPanel(prefs: ModeLayoutPrefs, panel: PanelId | null): ModeLayoutPrefs {
  if (panel) return { ...prefs, coding: 'workbench', codingPanel: panel }
  // closing the panel while workbench is preferred flips to chat-focused for this preference
  return { ...prefs, coding: 'chat' }
}
