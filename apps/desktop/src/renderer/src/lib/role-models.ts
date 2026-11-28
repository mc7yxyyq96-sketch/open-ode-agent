/**
 * BL-051 Settings → Sub-agents: which model each sub-agent role runs on. Pure, unit-tested.
 * Select values: '' = role default (the role file's model, else the main model), 'inherit' = always
 * the main session's model, 'provider/model' = that model.
 */
import type { RoleSummary } from '@ode/server'
import { t, tn } from '../i18n'
import { isConnectionId, modelPickerItems, providerLabel, type PickerProvider } from './model-picker'

export const FOLLOW_MAIN = 'inherit'

export interface RoleModelOption {
  value: string
  label: string
  disabled?: boolean
}
export interface RoleModelGroup {
  label: string
  options: RoleModelOption[]
  tint?: string
}

/** The select's current value for a role. */
export const roleModelValue = (r: Pick<RoleSummary, 'pinned'>) => r.pinned ?? ''

/** What to send to the server for a select value (null = clear back to the role default). */
export const valueToPin = (v: string): string | null => (v ? v : null)

/** "provider/model" → readable "model · Connection" (or the raw id when unknown). */
export function modelText(providers: PickerProvider[], id?: string): string {
  if (!id) return ''
  const slash = id.indexOf('/')
  if (slash <= 0) return id
  const pid = id.slice(0, slash)
  const model = id.slice(slash + 1)
  const p = providers.find((x) => x.id === pid)
  if (!p) return id
  if (pid === 'mock') return `${model} · Mock`
  return `${model} · ${providerLabel(p)}`
}

/** Option groups: the two follow choices first, then every usable model grouped by provider/connection. */
export function roleModelGroups(providers: PickerProvider[], role: Pick<RoleSummary, 'model' | 'pinned'>, _mainModel?: string): RoleModelGroup[] {
  const own = role.model ? modelText(providers, role.model) : ''
  const first: RoleModelOption[] = [
    { value: '', label: own ? t('Default · {model}', { model: own }) : t('Default · main model') },
    { value: FOLLOW_MAIN, label: t('Always the main model') },
  ]
  const groups: RoleModelGroup[] = [{ label: t('Defaults'), options: first }]
  const bySection = new Map<string, RoleModelGroup>()
  for (const it of modelPickerItems(providers)) {
    const value = it.id.replace('|', '/')
    let g = bySection.get(it.section)
    if (!g) {
      g = { label: it.disabled ? `${it.section} — ${it.description ?? t('unavailable')}` : it.section, options: [], ...(it.tint ? { tint: it.tint } : {}) }
      bySection.set(it.section, g)
      groups.push(g)
    }
    g.options.push({ value, label: it.label, ...(it.disabled ? { disabled: true } : {}) })
  }
  // a pinned model that is no longer listed (connection removed, model turned off) stays visible and selected
  const pin = role.pinned
  if (pin && pin !== FOLLOW_MAIN && !groups.some((g) => g.options.some((o) => o.value === pin)))
    groups.push({ label: t('Not available now'), options: [{ value: pin, label: modelText(providers, pin) }] })
  return groups
}

export type RoleModelTone = 'main' | 'role' | 'pinned' | 'missing'

/** One-line summary for a role row: what it will run on and why. */
export function roleModelSummary(providers: PickerProvider[], role: Pick<RoleSummary, 'model' | 'pinned'>, mainModel?: string): { text: string; tone: RoleModelTone } {
  const main = modelText(providers, mainModel) || t('the main model')
  if (role.pinned === FOLLOW_MAIN) return { text: t('Always the main model · {model}', { model: main }), tone: 'main' }
  if (role.pinned) {
    const usable = isUsable(providers, role.pinned)
    return { text: usable ? t('Pinned · {model}', { model: modelText(providers, role.pinned) }) : t('Pinned · {model} — not available, runs will fail', { model: modelText(providers, role.pinned) }), tone: usable ? 'pinned' : 'missing' }
  }
  if (role.model) return { text: t('Role file · {model}', { model: modelText(providers, role.model) }), tone: 'role' }
  return { text: t('Follows the main model · {model}', { model: main }), tone: 'main' }
}

/** A "provider/model" id whose provider can run right now (bare ids follow the main provider: assume usable). */
export function isUsable(providers: PickerProvider[], id: string): boolean {
  const slash = id.indexOf('/')
  if (slash <= 0) return true
  const p = providers.find((x) => x.id === id.slice(0, slash))
  if (!p || !p.available) return false
  if (isConnectionId(p.id)) return p.models.includes(id.slice(slash + 1))
  return true
}

/** Header counts: "3 of 9 roles pinned". */
export function pinnedCount(roles: Array<Pick<RoleSummary, 'pinned'>>): string {
  const n = roles.filter((r) => r.pinned).length
  return n ? tn(roles.length, '{pinned} of {n} role set here', '{pinned} of {n} roles set here', { pinned: n }) : tn(roles.length, '{n} role · all on their defaults', '{n} roles · all on their defaults')
}
