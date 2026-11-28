/**
 * BL-395j: removed skills go to a trash you can restore from, instead of being deleted.
 *   ~/.ode/skills-trash/<name>-<YYYYMMDD-HHMMSS>/   the skill folder as it was (SKILL.md + its files)
 *   ~/.ode/skills-trash/index.json                  where each one came from (scope, project folder, when, why)
 * Remove in the app / phone / CLI and a forced replace (import --force, Save as skill over an existing one) all move the
 * old folder here. Restore puts it back where it was (never over a skill of the same name). The trash keeps the newest
 * SKILL_TRASH_MAX entries for SKILL_TRASH_DAYS days. Folders the CLI kept before the index existed (BL-395i) are listed as
 * your skills. Only folders inside the trash are ever deleted for good, and only by prune or "Delete for good".
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import matter from 'gray-matter'
import { SkillLibraryError } from './builtin-sync'

export const SKILL_TRASH_MAX = 50
export const SKILL_TRASH_DAYS = 30
const ID_RE = /^[a-z0-9][a-z0-9-]{0,90}$/
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const STAMP_RE = /^(.+)-(\d{8})-(\d{6})(?:-\d+)?$/

export type SkillTrashReason = 'removed' | 'replaced'
export interface TrashedSkill {
  /** folder name in the trash */
  id: string
  name: string
  description: string
  scope: 'user' | 'project'
  /** the project folder a project skill came from */
  project?: string
  removedAt: string
  reason: SkillTrashReason
  files: number
}
interface IndexEntry {
  name: string
  scope: 'user' | 'project'
  project?: string
  removedAt: string
  reason: SkillTrashReason
}

export const skillTrashDir = (home = os.homedir()) => path.join(home, '.ode', 'skills-trash')
const indexFile = (home: string) => path.join(skillTrashDir(home), 'index.json')
const scopeDirOf = (scope: 'user' | 'project', cwd: string, home: string) => path.join(scope === 'project' ? cwd : home, '.ode', 'skills')

function readIndex(home: string): Record<string, IndexEntry> {
  try {
    const j = JSON.parse(fs.readFileSync(indexFile(home), 'utf8'))
    return j && typeof j.items === 'object' && j.items ? j.items : {}
  } catch {
    return {}
  }
}
function writeIndex(home: string, items: Record<string, IndexEntry>) {
  fs.mkdirSync(skillTrashDir(home), { recursive: true })
  const tmp = indexFile(home) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, items }, null, 2) + '\n')
  fs.renameSync(tmp, indexFile(home))
}

const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
function legacyWhen(id: string, dir: string): string {
  const m = id.match(STAMP_RE)
  if (m) {
    const [, , d, t] = m
    const iso = `${d!.slice(0, 4)}-${d!.slice(4, 6)}-${d!.slice(6, 8)}T${t!.slice(0, 2)}:${t!.slice(2, 4)}:${t!.slice(4, 6)}Z`
    if (!Number.isNaN(Date.parse(iso))) return new Date(iso).toISOString()
  }
  try {
    return fs.statSync(dir).mtime.toISOString()
  } catch {
    return new Date(0).toISOString()
  }
}
function countFiles(dir: string): number {
  let n = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1
  return n
}
function describe(dir: string): { name?: string; description: string } {
  try {
    const { data } = matter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))
    return { ...(typeof data.name === 'string' ? { name: data.name } : {}), description: typeof data.description === 'string' ? data.description.replace(/\s+/g, ' ').trim().slice(0, 240) : '' }
  } catch {
    return { description: '' }
  }
}
/** move a folder (rename; copy + remove across file systems) */
function moveDir(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  try {
    fs.renameSync(from, to)
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
    fs.cpSync(from, to, { recursive: true })
    fs.rmSync(from, { recursive: true, force: true })
  }
}

/** every trash entry, newest first (index entries + legacy CLI copies); entries whose folder is gone are skipped */
function allEntries(home: string): TrashedSkill[] {
  const root = skillTrashDir(home)
  if (!fs.existsSync(root)) return []
  const idx = readIndex(home)
  const out: TrashedSkill[] = []
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !ID_RE.test(e.name)) continue
    const dir = path.join(root, e.name)
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue
    const meta = idx[e.name]
    const d = describe(dir)
    const legacyName = e.name.match(STAMP_RE)?.[1]
    const name = meta?.name ?? (legacyName && NAME_RE.test(legacyName) ? legacyName : d.name && NAME_RE.test(d.name) ? d.name : '')
    if (!name) continue
    out.push({
      id: e.name,
      name,
      description: d.description,
      scope: meta?.scope === 'project' && meta.project ? 'project' : 'user',
      ...(meta?.scope === 'project' && meta.project ? { project: meta.project } : {}),
      removedAt: meta?.removedAt ?? legacyWhen(e.name, dir),
      reason: meta?.reason === 'replaced' ? 'replaced' : 'removed',
      files: countFiles(dir),
    })
  }
  return out.sort((a, b) => b.removedAt.localeCompare(a.removedAt) || b.id.localeCompare(a.id))
}

/** drop entries older than SKILL_TRASH_DAYS and all but the newest SKILL_TRASH_MAX; returns how many were deleted */
export function pruneSkillTrash(o: { home?: string; now?: Date; max?: number; days?: number } = {}): number {
  const home = o.home ?? os.homedir()
  const now = (o.now ?? new Date()).getTime()
  const max = o.max ?? SKILL_TRASH_MAX
  const cutoff = now - (o.days ?? SKILL_TRASH_DAYS) * 86_400_000
  const all = allEntries(home)
  const drop = all.filter((x, i) => i >= max || Date.parse(x.removedAt) < cutoff)
  if (!drop.length) return 0
  const idx = readIndex(home)
  for (const x of drop) {
    fs.rmSync(path.join(skillTrashDir(home), x.id), { recursive: true, force: true })
    delete idx[x.id]
  }
  writeIndex(home, idx)
  return drop.length
}

/** move a skill folder into the trash (used by trashSkill and by forced replaces in library.ts) */
export function moveSkillToTrash(o: { dir: string; name: string; scope: 'user' | 'project'; cwd: string; home?: string; reason?: SkillTrashReason; now?: Date }): TrashedSkill {
  const home = o.home ?? os.homedir()
  const now = o.now ?? new Date()
  const root = skillTrashDir(home)
  const base = `${o.name}-${stampOf(now)}`
  let id = base
  for (let i = 2; fs.existsSync(path.join(root, id)); i++) id = `${base}-${i}`
  const to = path.join(root, id)
  moveDir(o.dir, to)
  const entry: IndexEntry = { name: o.name, scope: o.scope, ...(o.scope === 'project' ? { project: path.resolve(o.cwd) } : {}), removedAt: now.toISOString(), reason: o.reason ?? 'removed' }
  const idx = readIndex(home)
  idx[id] = entry
  writeIndex(home, idx)
  pruneSkillTrash({ home, now })
  return { id, ...entry, description: describe(to).description, files: countFiles(to) }
}

/**
 * Remove one of your skills by moving it to the trash (same checks as removeSkill). A symlinked skill is only unlinked
 * (its target stays where it is), so nothing goes to the trash and this returns undefined.
 */
export function trashSkill(o: { scope: 'user' | 'project'; name: string; cwd: string; home?: string; reason?: SkillTrashReason; now?: Date }): TrashedSkill | undefined {
  const home = o.home ?? os.homedir()
  if (!NAME_RE.test(o.name)) throw new SkillLibraryError('A skill name is lowercase letters, digits and dashes (max 64), starting with a letter or digit.')
  const dir = path.join(scopeDirOf(o.scope, o.cwd, home), o.name)
  let st: fs.Stats
  try {
    st = fs.lstatSync(dir)
  } catch {
    throw new SkillLibraryError(`No skill folder named "${o.name}" there.`)
  }
  if (st.isSymbolicLink()) return void fs.unlinkSync(dir)
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) throw new SkillLibraryError(`"${o.name}" has no SKILL.md, so it is not a skill; nothing was deleted.`)
  return moveSkillToTrash({ dir, name: o.name, scope: o.scope, cwd: o.cwd, home, ...(o.reason ? { reason: o.reason } : {}), ...(o.now ? { now: o.now } : {}) })
}

/** what is in the trash, newest first; with `cwd`, project skills of other projects are left out */
export function listTrashedSkills(o: { home?: string; cwd?: string } = {}): TrashedSkill[] {
  const all = allEntries(o.home ?? os.homedir())
  if (!o.cwd) return all
  const here = path.resolve(o.cwd)
  return all.filter((x) => x.scope === 'user' || x.project === here)
}

function findEntry(home: string, id: string): TrashedSkill {
  if (!ID_RE.test(id)) throw new SkillLibraryError('Not a trash entry.')
  const x = allEntries(home).find((e) => e.id === id)
  if (!x) throw new SkillLibraryError('That skill is no longer in the trash.')
  return x
}

/** put a trashed skill back where it was; refuses when a skill of that name is there now */
export function restoreTrashedSkill(o: { id: string; home?: string }): { name: string; scope: 'user' | 'project'; dir: string; project?: string } {
  const home = o.home ?? os.homedir()
  const x = findEntry(home, o.id)
  if (x.scope === 'project' && (!x.project || !fs.existsSync(x.project))) throw new SkillLibraryError('The project folder this skill came from is gone, so it cannot go back there. Import it from the trash folder instead.')
  const dest = path.join(scopeDirOf(x.scope, x.project ?? '', home), x.name)
  if (fs.existsSync(dest)) throw new SkillLibraryError(`There is a skill named "${x.name}" there now. Rename or remove that one first.`)
  moveDir(path.join(skillTrashDir(home), x.id), dest)
  const idx = readIndex(home)
  if (idx[x.id]) {
    delete idx[x.id]
    writeIndex(home, idx)
  }
  return { name: x.name, scope: x.scope, dir: dest, ...(x.project ? { project: x.project } : {}) }
}

/** delete one trash entry for good */
export function purgeTrashedSkill(o: { id: string; home?: string }): void {
  const home = o.home ?? os.homedir()
  const x = findEntry(home, o.id)
  fs.rmSync(path.join(skillTrashDir(home), x.id), { recursive: true, force: true })
  const idx = readIndex(home)
  if (idx[x.id]) {
    delete idx[x.id]
    writeIndex(home, idx)
  }
}
