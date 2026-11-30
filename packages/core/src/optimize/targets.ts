/**
 * What `ode optimize` can improve: one skill (`skill:<name>`, its SKILL.md) or one sub-agent role (`role:<name>`, its
 * `<name>.md`). Only these add-on files are ever changed, never the app's own prompts or code. Approving a result
 * writes the new text in place (a bundled skill gets a user copy in ~/.ode/skills) and keeps the old text for rollback.
 */
import fs from 'node:fs'
import path from 'node:path'
import { builtinSkillsDir } from '../skills/builtin-sync'
import { SelfImproveError } from '../selfimprove/common'

export type TargetKind = 'skill' | 'role'
export interface TargetRef {
  kind: TargetKind
  name: string
}

const NAME_RE = /^[A-Za-z0-9][\w.-]{0,63}$/

export function parseTarget(s: string): TargetRef {
  const m = /^(skill|role):(.+)$/.exec(s.trim())
  if (!m || !NAME_RE.test(m[2]!)) throw new SelfImproveError('Pick what to optimize as skill:<name> or role:<name>.')
  return { kind: m[1] as TargetKind, name: m[2]! }
}
export const targetLabel = (t: TargetRef) => `${t.kind}:${t.name}`

export interface ResolvedTarget extends TargetRef {
  /** the file the current text was read from */
  source: string
  /** where an approved version is written (= source, except for a bundled skill) */
  writeTo: string
  text: string
  /** the path, relative to a worktree, where a candidate is placed for an evaluation chat */
  overlay: string
}

/** find the current text of a target (project first, then the user's folder, then bundled skills) */
export function resolveTarget(t: TargetRef, o: { home: string; cwd: string }): ResolvedTarget {
  const tries =
    t.kind === 'skill'
      ? [path.join(o.cwd, '.ode', 'skills', t.name, 'SKILL.md'), path.join(o.home, '.ode', 'skills', t.name, 'SKILL.md'), path.join(builtinSkillsDir(o.home), t.name, 'SKILL.md')]
      : [path.join(o.cwd, '.ode', 'agents', `${t.name}.md`), path.join(o.home, '.ode', 'agents', `${t.name}.md`)]
  const source = tries.find((f) => fs.existsSync(f))
  if (!source) throw new SelfImproveError(t.kind === 'skill' ? `No skill called ${t.name} (looked in .ode/skills and ~/.ode/skills).` : `No role file ${t.name}.md (looked in .ode/agents and ~/.ode/agents).`, 'not-found')
  const bundled = t.kind === 'skill' && source === tries[2]
  return {
    ...t,
    source,
    writeTo: bundled ? path.join(o.home, '.ode', 'skills', t.name, 'SKILL.md') : source,
    text: fs.readFileSync(source, 'utf8'),
    overlay: t.kind === 'skill' ? path.join('.ode', 'skills', t.name, 'SKILL.md') : path.join('.ode', 'agents', `${t.name}.md`),
  }
}

/** a candidate must still be a valid file of its kind */
export function checkTargetText(t: TargetRef, text: string, seed?: string): string | undefined {
  if (!text.trim()) return 'empty'
  if (text.length > 20_000) return 'longer than 20000 characters'
  const fm = /^---\s*\n[\s\S]*?\n---/
  if ((seed === undefined || fm.test(seed)) && !fm.test(text)) return 'the front matter (--- name / description ---) is missing'
  const nameOf = (x: string) => /\nname:\s*["']?([^\n"']+)/.exec(`\n${x.split(/\n---/)[0]}`)?.[1]?.trim()
  const want = seed !== undefined ? nameOf(seed) : t.name
  const name = nameOf(text)
  if (want && name !== want) return `the front matter must keep the name ${want}`
  return undefined
}

export interface AppliedVersion {
  file: string
  /** the text before (undefined: the file did not exist, e.g. a user copy of a bundled skill) */
  before?: string
  after: string
  at: string
}

/** write an approved text; returns what is needed to roll back */
export function writeTarget(file: string, text: string, now = new Date()): AppliedVersion {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
  return { file, ...(before !== undefined ? { before } : {}), after: text, at: now.toISOString() }
}

/** undo writeTarget; refuses when the file was edited since (the user's newer edit is kept) */
export function restoreTarget(v: AppliedVersion): void {
  const now = fs.existsSync(v.file) ? fs.readFileSync(v.file, 'utf8') : undefined
  if (now !== undefined && now !== v.after) throw new SelfImproveError(`${v.file} was edited after the result was applied; roll back by hand to keep your edit.`, 'state')
  if (v.before === undefined) {
    if (now !== undefined) fs.rmSync(v.file)
    const dir = path.dirname(v.file)
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir)
  } else writeTarget(v.file, v.before)
}
