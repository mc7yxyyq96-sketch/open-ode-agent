import type { PermissionRuleEntry, PermissionRuleSource } from './protocol'
import { readSettingsText } from '@ode/core'

/**
 * BL-214: label each rule in force with the place it comes from: the settings files (later files win ties, the way
 * they are merged), or "don't ask again" answers in this chat (anything else).
 */
export function permissionRuleSources(
  rules: { allow?: string[]; ask?: string[]; deny?: string[] },
  files: Array<{ source: 'user' | 'project' | 'local'; path: string }>,
  /**
   * BL-218: `own` = the chat's own rules when known (a leftover not among them is not the chat's); `unknown` = where
   * such leftovers came from (a settings file that is broken now, whose earlier rules are still in force)
   */
  o?: { own?: { allow?: string[]; ask?: string[]; deny?: string[] }; unknown?: PermissionRuleSource },
): PermissionRuleEntry[] {
  const fromFiles = files.map((f) => {
    try {
      const p = (JSON.parse(readSettingsText(f.path)) as { permissions?: Record<string, unknown> }).permissions ?? {}
      const list = (k: string) => (Array.isArray(p[k]) ? (p[k] as unknown[]).filter((x): x is string => typeof x === 'string') : [])
      return { source: f.source, allow: list('allow'), ask: list('ask'), deny: list('deny') }
    } catch {
      return { source: f.source, allow: [] as string[], ask: [] as string[], deny: [] as string[] }
    }
  })
  const out: PermissionRuleEntry[] = []
  for (const list of ['deny', 'ask', 'allow'] as const) {
    // each file accounts for as many copies of a rule as it has; leftovers came from this chat
    const left = new Map<string, Array<PermissionRuleSource>>()
    for (const f of fromFiles) for (const r of f[list]) left.set(r, [...(left.get(r) ?? []), f.source])
    const own = o?.own ? [...(o.own[list] ?? [])] : undefined
    for (const rule of rules[list] ?? []) {
      const q = left.get(rule)
      let source = q?.shift()
      if (!source) {
        const i = own ? own.indexOf(rule) : 0
        if (own && i >= 0) own.splice(i, 1)
        source = !own || i >= 0 ? 'session' : (o?.unknown ?? 'session')
      }
      out.push({ list, rule, source })
    }
  }
  return out
}

