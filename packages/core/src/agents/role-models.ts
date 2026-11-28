import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentRole } from './roles'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/**
 * BL-051: per-role model choice from Settings → Sub-agents, stored as `agentModels` in
 * `~/.ode/settings.json` (or a workspace settings file): role name → "provider/model", a bare
 * model of the main session's provider, or "inherit" (always follow the main session's model).
 * A role with no entry uses its own default (the role file's `model:`), else the main model.
 */
export type RoleModels = Record<string, string>

export const FOLLOW_MAIN = 'inherit'
const MODEL_RE = /^[^\s]{1,200}$/

/** A value we accept for one role (trimmed), or undefined. */
export function cleanRoleModel(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  if (t === 'main' || t === 'follow') return FOLLOW_MAIN
  return MODEL_RE.test(t) ? t : undefined
}

/** Keep only well-formed entries. */
export function cleanRoleModels(v: unknown): RoleModels {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: RoleModels = {}
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    const m = cleanRoleModel(raw)
    if (m && /^[a-z][a-z0-9-]{0,39}$/.test(k)) out[k] = m
  }
  return out
}

/** Where a role's model comes from at run time. */
export type RoleModelSource = 'settings' | 'role' | 'main'

/** Roles with the settings choices applied; `modelSource` tells the UI where each model came from. */
export function applyRoleModels(roles: AgentRole[], models?: RoleModels): Array<AgentRole & { modelSource: RoleModelSource; pinned?: string }> {
  return roles.map((r) => {
    const pin = models?.[r.name]
    if (pin === FOLLOW_MAIN) {
      const { model: _drop, ...rest } = r
      return { ...rest, modelSource: 'settings' as const, pinned: FOLLOW_MAIN }
    }
    if (pin) return { ...r, model: pin, modelSource: 'settings' as const, pinned: pin }
    return { ...r, modelSource: r.model ? ('role' as const) : ('main' as const) }
  })
}

export function userSettingsFile(home = os.homedir()) {
  return path.join(home, '.ode', 'settings.json')
}

function readJsonObject(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {}
  const parsed = JSON.parse(readSettingsText(file))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed as Record<string, unknown>
}

/** The choices saved in one settings file (default: the user's). */
export function readRoleModels(file: string): RoleModels {
  try {
    return cleanRoleModels(readJsonObject(file).agentModels)
  } catch {
    return {}
  }
}

/**
 * Save one role's choice (`null` clears it back to the role default). Other keys in the file are kept.
 * Returns the file's choices after the change.
 */
export function setRoleModel(file: string, role: string, model: string | null): RoleModels {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(role)) throw new Error(`invalid role name "${role}"`)
  const s = readJsonObject(file)
  const cur = cleanRoleModels(s.agentModels)
  if (model === null) delete cur[role]
  else {
    const m = cleanRoleModel(model)
    if (!m) throw new Error('model must be "provider/model", a model id or "inherit"')
    cur[role] = m
  }
  if (Object.keys(cur).length) s.agentModels = cur
  else delete s.agentModels
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return cur
}
