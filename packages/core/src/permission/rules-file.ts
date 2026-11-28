// BL-216: add / remove / edit permission rules in a settings file (the Permissions panel's Rules & test view).
// Only the file's `permissions.allow|ask|deny` arrays change; every other key and the rest of `permissions` stay.
import fs from 'node:fs'
import path from 'node:path'
import { parseRule } from './rules'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export type RuleListName = 'allow' | 'ask' | 'deny'
export const RULE_LIST_NAMES: RuleListName[] = ['allow', 'ask', 'deny']
export const MAX_RULE_LENGTH = 500

/** Why a rule string can't be saved, or undefined when it can. */
export function ruleProblem(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return 'rule must be a string'
  const r = raw.trim()
  if (!r) return 'rule is empty'
  if (r.length > MAX_RULE_LENGTH) return `rule is longer than ${MAX_RULE_LENGTH} characters`
  if (/[\r\n]/.test(r)) return 'rule must be on one line'
  try {
    parseRule(r)
  } catch {
    return 'rule must look like Tool or Tool(pattern), e.g. Bash(npm test*) or Edit(src/**)'
  }
  if (/^\s*[\w*-]+\s*\(\s*\)\s*$/.test(r)) return 'the brackets are empty: write a pattern, or leave the brackets out for the whole tool'
  return undefined
}

export interface RuleFileOp {
  op: 'add' | 'remove'
  list: RuleListName
  rule: string
}

export class RuleFileError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_file' | 'not_found' | 'invalid_rule',
  ) {
    super(message)
  }
}

function readObject(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readSettingsText(file))
  } catch (e: any) {
    throw new RuleFileError(`Invalid JSON in ${file}: ${e.message}`, 'invalid_file')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RuleFileError(`${file} is not a JSON object`, 'invalid_file')
  return parsed as Record<string, unknown>
}

/**
 * Work out the new content of a settings file after `ops` (in order) without writing it. `remove` takes out one
 * copy of the exact rule string (RuleFileError not_found when it isn't there); `add` appends the rule unless the
 * list already has it. Empty lists and an empty `permissions` object are dropped again.
 */
export function planRuleFileChange(file: string, ops: RuleFileOp[]): { next: Record<string, unknown>; changed: boolean } {
  const s = readObject(file)
  const p0 = s.permissions
  if (p0 !== undefined && (!p0 || typeof p0 !== 'object' || Array.isArray(p0))) throw new RuleFileError(`"permissions" in ${file} is not an object`, 'invalid_file')
  const perms: Record<string, unknown> = { ...((p0 as Record<string, unknown>) ?? {}) }
  let changed = false
  for (const o of ops) {
    const rule = o.rule.trim()
    const cur = perms[o.list]
    if (cur !== undefined && !Array.isArray(cur)) throw new RuleFileError(`"permissions.${o.list}" in ${file} is not a list`, 'invalid_file')
    const list = [...((cur as unknown[]) ?? [])]
    if (o.op === 'remove') {
      const i = list.findIndex((x) => x === o.rule || (typeof x === 'string' && x.trim() === rule))
      if (i < 0) throw new RuleFileError(`${o.rule} isn't in ${o.list} of ${file} any more`, 'not_found')
      list.splice(i, 1)
      changed = true
    } else {
      const bad = ruleProblem(rule)
      if (bad) throw new RuleFileError(bad, 'invalid_rule')
      if (!list.some((x) => typeof x === 'string' && x.trim() === rule)) {
        list.push(rule)
        changed = true
      }
    }
    if (list.length) perms[o.list] = list
    else delete perms[o.list]
  }
  const next = { ...s }
  if (Object.keys(perms).length) next.permissions = perms
  else delete next.permissions
  return { next, changed }
}

/** Write a planned change (creates the folder; keeps 2-space JSON like the other settings writers). */
export function writeRuleFile(file: string, next: Record<string, unknown>) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, next)
}

/** plan + write in one go; returns whether anything changed (nothing is written when it didn't) */
export function changeRuleFile(file: string, ops: RuleFileOp[]): boolean {
  const { next, changed } = planRuleFileChange(file, ops)
  if (changed) writeRuleFile(file, next)
  return changed
}
