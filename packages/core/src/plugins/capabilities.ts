/**
 * BL-387b: shape what a plugin brings (skills / commands / agents / MCP / hooks)
 * for Browse cards and the installer preview — nothing is executed.
 */
import fs from 'node:fs'
import type { PluginContents } from './index'
import { inspectPlugin } from './index'

/** Counts (+ short names) a plugin would add. Shown before Install. */
export interface PluginCapabilities {
  skills: number
  commands: number
  agents: number
  mcp: number
  hooks: number
  skillNames: string[]
  commandNames: string[]
  mcpNames: string[]
  hasHooks: boolean
  /** content digest when known (public index or inspected install) */
  digest?: string
  /** true when we read the plugin folder (not catalog metadata alone) */
  inspected: boolean
}

const short = (n: string, plugin?: string) => (plugin && n.startsWith(`${plugin}:`) ? n.slice(plugin.length + 1) : n)

/** Pure: counts from already-inspected plugin contents. */
export function capabilitiesFromContents(
  c: Pick<PluginContents, 'name' | 'skills' | 'commands' | 'agents' | 'mcpServers' | 'hookCommands' | 'hasHooks'>,
  o: { digest?: string } = {},
): PluginCapabilities {
  const skillNames = c.skills.map((s) => short(s.name, c.name)).slice(0, 8)
  const commandNames = c.commands.map((x) => x.name).slice(0, 8)
  const mcpNames = Object.keys(c.mcpServers).map((n) => short(n, c.name)).slice(0, 8)
  const hooks = c.hookCommands?.length ?? 0
  return {
    skills: c.skills.length,
    commands: c.commands.length,
    agents: c.agents.length,
    mcp: Object.keys(c.mcpServers).length,
    hooks,
    skillNames,
    commandNames,
    mcpNames,
    hasHooks: c.hasHooks || hooks > 0,
    ...(o.digest ? { digest: o.digest } : {}),
    inspected: true,
  }
}

/** Inspect a local plugin folder; returns undefined when the path is missing or unreadable. */
export function tryInspectCapabilities(root: string, o: { digest?: string } = {}): PluginCapabilities | undefined {
  try {
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) return undefined
    return capabilitiesFromContents(inspectPlugin(root), o)
  } catch {
    return undefined
  }
}

/** True when any capability count is non-zero (or we have a digest note to show). */
export const hasCapabilitySignal = (c?: PluginCapabilities | null) =>
  !!c && (c.skills > 0 || c.commands > 0 || c.agents > 0 || c.mcp > 0 || c.hooks > 0 || c.hasHooks || !!c.digest)
