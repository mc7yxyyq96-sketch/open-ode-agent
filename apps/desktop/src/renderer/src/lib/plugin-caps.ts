/** BL-387: what a plugin brings, shown before it is installed */
import { t as tr } from '../i18n'

export interface CapsInput {
  skills?: number
  commands?: number
  agents?: number
  mcp?: number
  hooks?: number
  skillNames?: string[]
  commandNames?: string[]
  mcpNames?: string[]
  hasHooks?: boolean
  digest?: string
  inspected?: boolean
}

/** Fact chips: "1 skill · 2 commands · MCP · hooks". Empty when nothing known. */
export function capabilitiesFacts(c?: CapsInput | null): string[] {
  if (!c) return []
  const f: string[] = []
  if (c.skills) f.push(c.skills === 1 ? tr('1 skill') : tr('{n} skills', { n: c.skills }))
  if (c.commands) f.push(c.commands === 1 ? tr('1 command') : tr('{n} commands', { n: c.commands }))
  if (c.agents) f.push(c.agents === 1 ? tr('1 agent') : tr('{n} agents', { n: c.agents }))
  if (c.mcp) f.push(c.mcp === 1 ? tr('1 MCP server') : tr('{n} MCP servers', { n: c.mcp }))
  if (c.hooks || c.hasHooks) f.push(c.hooks && c.hooks > 1 ? tr('{n} hooks', { n: c.hooks }) : tr('hooks'))
  return f
}

/** One-line / multi-line capabilities + trust note for the installer. */
export function capabilitiesSummary(c?: CapsInput | null): { facts: string[]; detail: string; trust?: string } | undefined {
  if (!c) return undefined
  const facts = capabilitiesFacts(c)
  const bits: string[] = []
  if (c.skillNames?.length) bits.push(tr('Skills: {names}', { names: c.skillNames.slice(0, 6).join(tr(', ')) }))
  if (c.commandNames?.length) bits.push(tr('Commands: {names}', { names: c.commandNames.slice(0, 6).map((n) => `/${n}`).join(tr(', ')) }))
  if (c.mcpNames?.length) bits.push(tr('MCP: {names}', { names: c.mcpNames.slice(0, 4).join(tr(', ')) }))
  if (c.hooks || c.hasHooks) bits.push(tr('Hooks stay off until you trust them.'))
  const detail = bits.join(' · ') || (facts.length ? facts.join(' · ') : '')
  const trust = c.digest
    ? tr('Pinned digest {digest}. Install verifies the files match.', { digest: c.digest.slice(0, 19) + '…' })
    : c.inspected
      ? tr('Previewed from the plugin folder. Nothing runs until you Install.')
      : facts.length
        ? tr('Open Install to preview files, digest, and trust options.')
        : undefined
  if (!facts.length && !detail && !trust) return undefined
  return { facts, detail, ...(trust ? { trust } : {}) }
}
