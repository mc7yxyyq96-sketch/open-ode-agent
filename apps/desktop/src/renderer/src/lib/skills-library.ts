/** BL-382a: helpers for the skills library page */
import type { LibrarySkillSummary, SkillImportPreview, SkillLayer } from '@ode/server'

export const LAYER_ORDER: SkillLayer[] = ['project', 'claude-project', 'user', 'claude-user', 'builtin', 'plugin']

export const LAYER_LABEL: Record<SkillLayer, string> = {
  project: 'This project',
  'claude-project': 'Claude Code · project',
  user: 'Your skills',
  'claude-user': 'Claude Code · user',
  builtin: 'Built-in',
  plugin: 'Plugin',
}

export const LAYER_HINT: Record<SkillLayer, string> = {
  project: 'In this folder’s .ode/skills — shared with the team when the project is in git',
  'claude-project': 'Claude Code project skills, read in place (never written by Ode Agent)',
  user: 'In ~/.ode/skills — yours on every project',
  'claude-user': 'Claude Code user skills, read in place',
  builtin: 'Shipped with Ode Agent; switch one off if you don’t need it',
  plugin: 'Comes with an installed plugin',
}

export function groupByLayer(skills: LibrarySkillSummary[]): Array<{ layer: SkillLayer; skills: LibrarySkillSummary[] }> {
  const m = new Map<SkillLayer, LibrarySkillSummary[]>()
  for (const s of skills) {
    const a = m.get(s.layer) ?? []
    a.push(s)
    m.set(s.layer, a)
  }
  return LAYER_ORDER.filter((l) => m.has(l)).map((layer) => ({ layer, skills: m.get(layer)! }))
}


/**
 * Search. BL-395g: the search needs every word (name, description, layer id or the shown layer label,
 * e.g. “内置 测试”); `layerText` gives the label in the UI language.
 */
export function filterLibrary(skills: LibrarySkillSummary[], q: string, layerText?: (l: SkillLayer) => string): LibrarySkillSummary[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return skills
  return skills.filter((s) => {
    const hay = `${s.name} ${s.description} ${s.layer} ${LAYER_LABEL[s.layer]} ${layerText?.(s.layer) ?? ''}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/**
 * BL-395g: library bulk switch — built-ins are the only layer with a library on / off. Offered only when the list is
 * narrowed (space chip or search), never for the whole unfiltered library. `off` = shown built-ins that are on,
 * `on` = shown built-ins that are off.
 */
export function libraryBulk(shown: LibrarySkillSummary[], narrowed: boolean): { off: string[]; on: string[] } | null {
  if (!narrowed) return null
  const b = shown.filter((s) => s.layer === 'builtin')
  if (!b.length) return null
  return { off: b.filter((s) => s.enabled).map((s) => s.name), on: b.filter((s) => !s.enabled).map((s) => s.name) }
}

export function importPreviewLine(p: SkillImportPreview): string {
  const bits = [`${p.files} file${p.files === 1 ? '' : 's'}`, `${Math.max(1, Math.round(p.bytes / 1024))} KB`]
  if (p.scripts.length) bits.push(`${p.scripts.length} script${p.scripts.length === 1 ? '' : 's'}`)
  if (p.exists.length) bits.push(`already in: ${p.exists.join(', ')}`)
  return bits.join(' · ')
}

export const NEW_SKILL_BODY = `# Steps

1. …
`

/** BL-386: layer precedence shown above the library list */
export const LAYER_PRECEDENCE =
  'When two skills share a name, the higher layer wins: This project → Claude project → Your skills → Claude user → Built-in → Plugin.'

/** format version + last-edited for a library row */
export function skillMetaLine(s: { version?: number; updatedAt?: string }): string | undefined {
  const bits: string[] = []
  if (s.version != null) bits.push(`v${s.version}`)
  if (s.updatedAt) {
    const d = Date.parse(s.updatedAt)
    if (Number.isFinite(d)) {
      try {
        bits.push(new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))
      } catch {
        bits.push(s.updatedAt)
      }
    }
  }
  return bits.length ? bits.join(' · ') : undefined
}

/** pick chat text to turn into a skill: selection first, else the last finished assistant reply */
export function chatSourceForSkill(o: {
  selection?: string | null
  items?: Array<{ kind: string; streaming?: boolean; text?: string }>
}): string {
  const sel = (o.selection ?? '').trim()
  if (sel) return sel
  const items = o.items ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.kind === 'assistant' && !it.streaming && it.text?.trim()) return it.text.trim()
  }
  return ''
}
