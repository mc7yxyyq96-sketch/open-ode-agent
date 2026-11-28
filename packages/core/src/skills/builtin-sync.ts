/**
 * BL-382a: the built-in skills layer on disk. Kept apart from library.ts so `defaultSkillDirs` (instructions/system-prompt)
 * can call it without an import cycle.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import matter from 'gray-matter'
import { BUILTIN_SKILLS, type BuiltinSkill } from './builtin'

export class SkillLibraryError extends Error {}

export const builtinSkillsDir = (home = os.homedir()) => path.join(home, '.ode', 'skills-builtin')
const builtinStateFile = (home: string) => path.join(home, '.ode', 'skills-builtin.json')
export const BUILTIN_MARKER = '.hi-builtin'

/** `ODE_BUILTIN_SKILLS=0` turns the built-in layer off for a process (evals, bare runs) */
export const builtinSkillsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.ODE_BUILTIN_SKILLS !== '0'

export function readDisabled(home: string): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(builtinStateFile(home), 'utf8'))
    return Array.isArray(j?.disabled) ? j.disabled.filter((x: unknown) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export const builtinSkillText = (b: BuiltinSkill) => matter.stringify(b.body, { name: b.name, description: b.description })

const synced = new Map<string, string>()

/**
 * Write the built-in skills that are switched on to `~/.ode/skills-builtin/` and remove copies that are switched off or
 * no longer shipped. Idempotent and cheap (memoized per home + disabled set); never throws (read-only homes just have no
 * built-in layer).
 */
export function syncBuiltinSkills(home = os.homedir(), o: { force?: boolean } = {}): void {
  const disabled = readDisabled(home)
  const key = `${BUILTIN_SKILLS.map((b) => `${b.name}${b.version}`).join(',')}|${disabled.sort().join(',')}`
  if (!o.force && synced.get(home) === key) return
  try {
    const dir = builtinSkillsDir(home)
    fs.mkdirSync(dir, { recursive: true })
    const want = new Map(BUILTIN_SKILLS.filter((b) => !disabled.includes(b.name)).map((b) => [b.name, b]))
    for (const [name, b] of want) {
      const d = path.join(dir, name)
      fs.mkdirSync(d, { recursive: true })
      const text = builtinSkillText(b)
      const file = path.join(d, 'SKILL.md')
      let cur = ''
      try {
        cur = fs.readFileSync(file, 'utf8')
      } catch {
        /* new */
      }
      if (cur !== text) fs.writeFileSync(file, text)
      fs.writeFileSync(path.join(d, BUILTIN_MARKER), `${b.version}\n`)
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      // only folders we wrote (marker) are ever removed
      if (e.isDirectory() && !want.has(e.name) && fs.existsSync(path.join(dir, e.name, BUILTIN_MARKER))) fs.rmSync(path.join(dir, e.name), { recursive: true, force: true })
    }
    synced.set(home, key)
  } catch {
    synced.delete(home)
  }
}

/** switch one built-in skill on or off (a switched-off one is removed from the folder, so every loader skips it) */
export function setBuiltinSkillEnabled(name: string, enabled: boolean, home = os.homedir()): void {
  setBuiltinSkillsEnabled([name], enabled, home)
}

/**
 * BL-395g: switch several built-ins in one write + one sync (library bulk "Turn these N off / on").
 * Every name must be a shipped built-in, or nothing changes. Returns how many actually changed state.
 */
export function setBuiltinSkillsEnabled(names: string[], enabled: boolean, home = os.homedir()): { changed: number } {
  const unknown = names.find((n) => !BUILTIN_SKILLS.some((b) => b.name === n))
  if (unknown !== undefined) throw new SkillLibraryError(`No built-in skill named "${unknown}".`)
  const off = new Set(readDisabled(home))
  const before = off.size
  for (const name of new Set(names)) {
    if (enabled) off.delete(name)
    else off.add(name)
  }
  const changed = Math.abs(off.size - before)
  if (!changed && names.length > 1) return { changed: 0 }
  fs.mkdirSync(path.dirname(builtinStateFile(home)), { recursive: true })
  const tmp = `${builtinStateFile(home)}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ disabled: [...off].sort() }, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, builtinStateFile(home))
  syncBuiltinSkills(home, { force: true })
  return { changed }
}

