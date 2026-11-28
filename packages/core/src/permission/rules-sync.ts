// BL-218: open chats follow permission rules that change in the settings files outside the Permissions panel
// (a hand edit, `git pull`, another app). A cheap stat "stamp" of the files is compared before each check; only
// when it moves are the files read again. The chat's own rules ("Allow always" in this chat) are kept on top.
import fs from 'node:fs'
import type { PermissionEngine, PermissionRules } from './engine'
import { RULE_LIST_NAMES, ruleProblem } from './rules-file'

export type FullRules = { allow: string[]; ask: string[]; deny: string[] }

export function fullRules(r: PermissionRules | undefined): FullRules {
  return { allow: [...(r?.allow ?? [])], ask: [...(r?.ask ?? [])], deny: [...(r?.deny ?? [])] }
}

/** what each file looks like on disk now (a missing file counts too, so creating or deleting one is a change) */
export function rulesFilesStamp(files: string[]): string[] {
  return files.map((f) => {
    try {
      const s = fs.statSync(f)
      return `${s.mtimeMs}:${s.size}:${s.ino}`
    } catch {
      return '-'
    }
  })
}

export interface RulesFileProblem {
  file: string
  message: string
}

/**
 * The first settings file whose permission rules can't be used: not JSON, not an object, `permissions.allow|ask|deny`
 * not a list, or a rule that doesn't parse. Missing files are fine.
 */
export function rulesFileProblem(files: string[]): RulesFileProblem | undefined {
  for (const file of files) {
    let text: string
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch (e: any) {
      return { file, message: `not valid JSON (${e?.message ?? e})` }
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { file, message: 'not a JSON object' }
    const p = (j as { permissions?: unknown }).permissions
    if (p === undefined) continue
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { file, message: '"permissions" is not an object' }
    for (const k of RULE_LIST_NAMES) {
      const list = (p as Record<string, unknown>)[k]
      if (list === undefined) continue
      if (!Array.isArray(list)) return { file, message: `"permissions.${k}" is not a list` }
      for (const r of list) {
        const why = ruleProblem(r)
        if (why) return { file, message: `${k} rule ${JSON.stringify(r)}: ${why}` }
      }
    }
  }
  return undefined
}

/** `all` minus `base`, one copy at a time (a rule the file has once but the chat also added stays once) */
export function subtractRules(all: PermissionRules, base: PermissionRules): FullRules {
  const out = fullRules(undefined)
  for (const k of RULE_LIST_NAMES) {
    const left = [...(base[k] ?? [])]
    for (const r of all[k] ?? []) {
      const i = left.indexOf(r)
      if (i >= 0) left.splice(i, 1)
      else out[k].push(r)
    }
  }
  return out
}

/** the file rules followed by the chat's own rules (no repeats of the same rule) */
export function mergeRules(base: PermissionRules, own: PermissionRules): FullRules {
  const out = fullRules(base)
  for (const k of RULE_LIST_NAMES) for (const r of own[k] ?? []) if (!out[k].includes(r)) out[k].push(r)
  return out
}

/** rule-by-rule difference between two sets of file rules, for the "rules updated" note */
export function diffRules(before: PermissionRules, after: PermissionRules): { added: Array<{ list: keyof FullRules; rule: string }>; removed: Array<{ list: keyof FullRules; rule: string }> } {
  const added = [] as Array<{ list: keyof FullRules; rule: string }>
  const removed = [] as Array<{ list: keyof FullRules; rule: string }>
  const a = subtractRules(after, before)
  const r = subtractRules(before, after)
  for (const k of RULE_LIST_NAMES) {
    for (const rule of a[k]) added.push({ list: k, rule })
    for (const rule of r[k]) removed.push({ list: k, rule })
  }
  return { added, removed }
}

export interface RulesSyncResult {
  /** the engine got new rules */
  changed: boolean
  /** the files that changed on disk since the last look */
  files?: string[]
  /** a settings file can't be used (bad JSON or a bad rule): the engine keeps the rules it had */
  error?: RulesFileProblem
  added?: Array<{ list: keyof FullRules; rule: string }>
  removed?: Array<{ list: keyof FullRules; rule: string }>
}

export interface RulesFollowerOptions {
  engine: PermissionEngine
  /** the settings files the rules come from */
  files: () => string[]
  /** the merged file rules (plus anything else that isn't the chat's own, e.g. bot rules); may throw */
  load: () => PermissionRules | undefined
  /** the file rules the engine was built from (default: load() now) */
  base?: PermissionRules
  /** called after a check that changed something or hit/cleared an error */
  onChange?: (r: RulesSyncResult) => void
}

/**
 * Keeps one engine in step with its settings files. `check()` is cheap when nothing moved (a few stats) and is
 * hooked in front of every permission decision, so a hand edit applies from the next tool call, mid-turn too.
 */
export class RulesFollower {
  private base: FullRules
  private stamp: string[]
  private lastError?: RulesFileProblem
  constructor(private o: RulesFollowerOptions) {
    this.stamp = rulesFilesStamp(o.files())
    this.lastError = rulesFileProblem(o.files())
    let base = o.base
    if (!base) {
      try {
        base = o.load()
      } catch (e: any) {
        this.lastError ??= { file: '', message: e?.message ?? String(e) }
      }
    }
    this.base = fullRules(base)
  }

  /** the file rules the engine is following now */
  fileRules(): FullRules {
    return fullRules(this.base)
  }

  /** the chat's own rules: what the engine has beyond the file rules */
  ownRules(): FullRules {
    return subtractRules(this.o.engine.rules(), this.base)
  }

  /** why the files couldn't be used at the last look, if they couldn't (the engine kept its rules) */
  error(): RulesFileProblem | undefined {
    return this.lastError
  }

  /**
   * The rules were changed through the panel (the caller wrote the files and gave the engine its new rules): take
   * the new file rules as the base without reporting the write as an outside change.
   */
  adopt(base: PermissionRules) {
    this.base = fullRules(base)
    this.stamp = rulesFilesStamp(this.o.files())
    this.lastError = rulesFileProblem(this.o.files())
  }

  /** look at the files again; `force` reads them even when nothing moved on disk */
  check(force = false): RulesSyncResult {
    const files = this.o.files()
    const stamp = rulesFilesStamp(files)
    const moved = files.filter((_, i) => stamp[i] !== this.stamp[i])
    if (!force && !moved.length) return { changed: false, ...(this.lastError ? { error: this.lastError } : {}) }
    this.stamp = stamp
    const report = (r: RulesSyncResult) => (this.o.onChange?.(r), r)
    const problem = rulesFileProblem(files)
    if (problem) {
      const fresh = JSON.stringify(problem) !== JSON.stringify(this.lastError)
      this.lastError = problem
      const r: RulesSyncResult = { changed: false, files: moved, error: problem }
      return fresh ? report(r) : r
    }
    let next: FullRules
    try {
      next = fullRules(this.o.load())
      if (JSON.stringify(next) !== JSON.stringify(this.base)) this.o.engine.setRules(mergeRules(next, this.ownRules()))
    } catch (e: any) {
      const problem = { file: '', message: e?.message ?? String(e) }
      const fresh = JSON.stringify(problem) !== JSON.stringify(this.lastError)
      this.lastError = problem
      const r: RulesSyncResult = { changed: false, files: moved, error: problem }
      return fresh ? report(r) : r
    }
    const hadError = !!this.lastError
    this.lastError = undefined
    if (JSON.stringify(next) === JSON.stringify(this.base)) return hadError ? report({ changed: false, files: moved }) : { changed: false, files: moved }
    const d = diffRules(this.base, next)
    this.base = next
    return report({ changed: true, files: moved, ...d })
  }
}
