/**
 * BL-382a: the skills library. Layers (first name wins, same order the loader uses):
 *   project  <cwd>/.ode/skills            you / the team, in git
 *   claude   <cwd>/.claude/skills           Claude Code project skills, read in place
 *   user     ~/.ode/skills                yours, everywhere
 *   claude   ~/.claude/skills               Claude Code user skills, read in place (never written)
 *   builtin  ~/.ode/skills-builtin        shipped with Ode Agent (builtin.ts), rewritten when the app updates
 * plus plugin skills (`plugin:skill`). This file lists them with their layer, creates / edits / removes your own (version +
 * updatedAt), imports a skill folder (preview first), exports one, and drafts a skill from chat text (BL-386). Nothing here writes outside `.ode/skills`, `~/.ode/skills-builtin` and the
 * export destination you name; `.claude` folders are only ever read.
 */
import fs from 'node:fs'
import { writeTextAtomic } from '../settings-text'
import os from 'node:os'
import path from 'node:path'
import matter from 'gray-matter'
import type { SkillInfo } from '../instructions/system-prompt'
import { loadSkills } from '../instructions/system-prompt'
import { countSecrets } from '../secrets/redact'
import { BUILTIN_SKILLS, } from './builtin'
import { trashSkill } from './skill-trash'
import { BUILTIN_MARKER, SkillLibraryError, builtinSkillsDir, builtinSkillsEnabled, readDisabled, syncBuiltinSkills } from './builtin-sync'

export type SkillLayer = 'project' | 'claude-project' | 'user' | 'claude-user' | 'builtin' | 'plugin'

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
/** a plugin skill as the library lists it (`plugin:skill`); read-only names */
export const PLUGIN_SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$/i
const MAX_BODY = 20_000
const MAX_FILES = 200
const MAX_BYTES = 5 * 1024 * 1024
const SCRIPT_EXT = new Set(['.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.cjs', '.ts', '.rb', '.pl', '.ps1', '.bat', '.cmd', '.exe'])
const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store'])

export const userSkillsDir = (home = os.homedir()) => path.join(home, '.ode', 'skills')
export const projectSkillsDir = (cwd: string) => path.join(cwd, '.ode', 'skills')
/** the layer a skill folder belongs to (by the directory it was found in) */
export function skillLayerOf(s: Pick<SkillInfo, 'root' | 'plugin'>, cwd: string, home = os.homedir()): SkillLayer {
  if (s.plugin) return 'plugin'
  const r = s.root ? path.resolve(s.root) : ''
  if (r === path.resolve(projectSkillsDir(cwd))) return 'project'
  if (r === path.resolve(cwd, '.claude', 'skills')) return 'claude-project'
  if (r === path.resolve(builtinSkillsDir(home))) return 'builtin'
  if (r === path.resolve(home, '.claude', 'skills')) return 'claude-user'
  return 'user'
}

export interface LibrarySkill extends SkillInfo {
  layer: SkillLayer
  /** a skill with the same name from a higher layer is what the agent gets */
  shadowedBy?: SkillLayer
  /** built-in skills only: false when switched off (then `path` is empty) */
  enabled: boolean
  /** frontmatter version (user/project skills; built-ins use their shipped version) */
  version?: number
  /** ISO time of last edit (user/project); missing on older skills until edited */
  updatedAt?: string
  /** you can edit it in place (your own `.ode/skills` folders) */
  editable: boolean
}

/** every skill from every layer, shadowed ones included and marked, switched-off built-ins listed with `enabled: false` */
export function listSkillLibrary(o: { cwd: string; home?: string; dirs?: string[]; plugins?: SkillInfo[] }): LibrarySkill[] {
  const home = o.home ?? os.homedir()
  if (builtinSkillsEnabled()) syncBuiltinSkills(home)
  const dirs = o.dirs ?? [projectSkillsDir(o.cwd), path.join(o.cwd, '.claude', 'skills'), userSkillsDir(home), path.join(home, '.claude', 'skills'), ...(builtinSkillsEnabled() ? [builtinSkillsDir(home)] : [])]
  const out: LibrarySkill[] = []
  const seen = new Map<string, SkillLayer>()
  const add = (s: SkillInfo, layer: SkillLayer) => {
    const by = seen.get(s.name)
    if (!by) seen.set(s.name, layer)
    const b = layer === 'builtin' ? BUILTIN_SKILLS.find((x) => x.name === s.name) : undefined
    const meta = s.path ? readSkillMeta(s.path) : {}
    const editable = layer === 'user' || layer === 'project'
    out.push({
      ...s,
      layer,
      enabled: true,
      editable,
      ...(by ? { shadowedBy: by } : {}),
      ...(b ? { version: b.version } : meta.version != null ? { version: meta.version } : {}),
      ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
    })
  }
  for (const d of dirs) for (const s of loadSkills([d])) add(s, skillLayerOf(s, o.cwd, home))
  for (const s of o.plugins ?? []) add(s, 'plugin')
  if (builtinSkillsEnabled()) {
    const off = readDisabled(home)
    for (const b of BUILTIN_SKILLS.filter((x) => off.includes(x.name))) out.push({ name: b.name, description: b.description, path: '', layer: 'builtin', enabled: false, editable: false, version: b.version })
  }
  return out
}

function scopeDir(scope: 'user' | 'project', cwd: string, home: string) {
  return scope === 'project' ? projectSkillsDir(cwd) : userSkillsDir(home)
}

function checkName(name: string) {
  if (!SKILL_NAME_RE.test(name)) throw new SkillLibraryError('A skill name is lowercase letters, digits and dashes (max 64), starting with a letter or digit.')
}

/** read version / updatedAt from a SKILL.md without loading the body */
export function readSkillMeta(file: string): { version?: number; updatedAt?: string } {
  try {
    const { data } = matter(fs.readFileSync(file, 'utf8'))
    const version = typeof data.version === 'number' && Number.isFinite(data.version) ? Math.max(1, Math.floor(data.version)) : typeof data.version === 'string' && /^\d+$/.test(data.version) ? Math.max(1, parseInt(data.version, 10)) : undefined
    const updatedAt = typeof data.updatedAt === 'string' && data.updatedAt.trim() ? data.updatedAt.trim() : undefined
    return { ...(version != null ? { version } : {}), ...(updatedAt ? { updatedAt } : {}) }
  } catch {
    return {}
  }
}

export interface SkillDetail {
  name: string
  description: string
  body: string
  scope: 'user' | 'project'
  path: string
  dir: string
  version: number
  updatedAt?: string
}

/** read one of your own skills for the edit form (user / project only) */
export function readSkill(o: { scope: 'user' | 'project'; name: string; cwd: string; home?: string }): SkillDetail {
  const home = o.home ?? os.homedir()
  checkName(o.name)
  const dir = path.join(scopeDir(o.scope, o.cwd, home), o.name)
  const file = path.join(dir, 'SKILL.md')
  if (!fs.existsSync(file)) throw new SkillLibraryError(`No skill folder named "${o.name}" there.`)
  const parsed = matter(fs.readFileSync(file, 'utf8'))
  const meta = readSkillMeta(file)
  return {
    name: String(parsed.data.name ?? o.name),
    description: String(parsed.data.description ?? '').replace(/\s+/g, ' ').trim(),
    body: String(parsed.content ?? '').replace(/^\n/, ''),
    scope: o.scope,
    path: file,
    dir,
    version: meta.version ?? 1,
    ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
  }
}

/** edit one of your own skills in place; bumps version and sets updatedAt; optional rename */
export function editSkill(o: {
  scope: 'user' | 'project'
  name: string
  cwd: string
  home?: string
  description?: string
  body?: string
  newName?: string
}): { path: string; dir: string; version: number; updatedAt: string; name: string } {
  const home = o.home ?? os.homedir()
  const cur = readSkill({ scope: o.scope, name: o.name, cwd: o.cwd, home })
  const description = (o.description !== undefined ? o.description : cur.description).replace(/\s+/g, ' ').trim()
  const body = o.body !== undefined ? o.body : cur.body
  if (!description) throw new SkillLibraryError('A skill needs a description: what it does and when to use it.')
  if (description.length > 240) throw new SkillLibraryError('Keep the description under 240 characters.')
  if (!body.trim()) throw new SkillLibraryError('A skill needs instructions.')
  if (body.length > MAX_BODY) throw new SkillLibraryError(`Keep the instructions under ${MAX_BODY} characters; put long references in separate files.`)
  if (countSecrets(`${description}\n${body}`) > 0) throw new SkillLibraryError('This text contains something that looks like a key or password. Skills are plain files; leave secrets out.')
  let name = o.name
  if (o.newName !== undefined && o.newName !== o.name) {
    checkName(o.newName)
    const dest = path.join(scopeDir(o.scope, o.cwd, home), o.newName)
    if (fs.existsSync(dest)) throw new SkillLibraryError(`A skill folder named "${o.newName}" already exists there.`)
    fs.renameSync(cur.dir, dest)
    name = o.newName
  }
  const dir = path.join(scopeDir(o.scope, o.cwd, home), name)
  const file = path.join(dir, 'SKILL.md')
  const version = (cur.version ?? 1) + 1
  const updatedAt = new Date().toISOString()
  // keep any extra frontmatter keys we do not manage
  const prev = matter(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : matter.stringify(body, {}))
  const data = { ...prev.data, name, description, version, updatedAt }
  writeTextAtomic(file, matter.stringify(body.trim() + '\n', data))
  return { path: file, dir, version, updatedAt, name }
}

/**
 * BL-386: turn selected chat text (or the last assistant reply) into a skill draft.
 * Pure — does not write. Name is derived from a leading `# heading` or the first few words.
 */
export function draftSkillFromChat(text: string): { name: string; description: string; body: string } {
  const raw = text.replace(/\r\n/g, '\n').trim()
  if (!raw) throw new SkillLibraryError('Nothing to save as a skill. Select text in the chat, or wait for a reply.')
  if (raw.length > MAX_BODY) throw new SkillLibraryError(`Keep the selection under ${MAX_BODY} characters.`)
  const heading = raw.match(/^#+\s+(.+)$/m)?.[1]?.trim()
  const firstLine = raw.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('```')) ?? 'chat-skill'
  const seed = heading || firstLine.replace(/^[-*\d.)\s]+/, '')
  const name = (/[a-z0-9]/i.test(seed) ? safeName(seed).slice(0, 48) : asciiNameFrom(raw)) || 'from-chat'
  let description = (heading || firstLine).replace(/\s+/g, ' ').trim()
  if (description.length > 240) description = description.slice(0, 237) + '...'
  if (description.length < 3) description = 'Saved from a chat turn'
  // strip a leading H1 that became the name so the body does not repeat it
  let body = raw
  if (heading) body = body.replace(new RegExp(`^#+\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\n?`), '')
  body = body.trim()
  if (!body) body = raw
  if (countSecrets(`${description}\n${body}`) > 0) throw new SkillLibraryError('This text contains something that looks like a key or password. Skills are plain files; leave secrets out.')
  return { name, description, body }
}

/** create a skill from chat text (draft + write); refuses overwrite unless force */
export function createSkillFromChat(o: {
  scope: 'user' | 'project'
  text: string
  cwd: string
  home?: string
  name?: string
  description?: string
  force?: boolean
}): { path: string; dir: string; version: number; updatedAt: string; name: string; draft: { name: string; description: string; body: string } } {
  const draft = draftSkillFromChat(o.text)
  const name = o.name ? (checkName(o.name), o.name) : draft.name
  const description = o.description?.trim() ? o.description : draft.description
  const home = o.home ?? os.homedir()
  if (o.force) {
    const dir = path.join(scopeDir(o.scope, o.cwd, home), name)
    // BL-395j: the replaced skill goes to the trash, so it can be restored
    if (fs.existsSync(dir)) trashSkill({ scope: o.scope, name, cwd: o.cwd, home, reason: 'replaced' })
  }
  const r = createSkill({ scope: o.scope, name, description, body: draft.body, cwd: o.cwd, home })
  return { ...r, name, draft: { ...draft, name, description } }
}


/** write `<scope>/<name>/SKILL.md`; refuses to overwrite and refuses text that contains a secret */
export function createSkill(o: { scope: 'user' | 'project'; name: string; description: string; body: string; cwd: string; home?: string }): { path: string; dir: string; version: number; updatedAt: string } {
  const home = o.home ?? os.homedir()
  checkName(o.name)
  const description = o.description.replace(/\s+/g, ' ').trim()
  if (!description) throw new SkillLibraryError('A skill needs a description: what it does and when to use it.')
  if (description.length > 240) throw new SkillLibraryError('Keep the description under 240 characters.')
  if (!o.body.trim()) throw new SkillLibraryError('A skill needs instructions.')
  if (o.body.length > MAX_BODY) throw new SkillLibraryError(`Keep the instructions under ${MAX_BODY} characters; put long references in separate files.`)
  if (countSecrets(`${description}\n${o.body}`) > 0) throw new SkillLibraryError('This text contains something that looks like a key or password. Skills are plain files; leave secrets out.')
  const dir = path.join(scopeDir(o.scope, o.cwd, home), o.name)
  if (fs.existsSync(dir)) throw new SkillLibraryError(`A skill folder named "${o.name}" already exists there.`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'SKILL.md')
  const now = new Date().toISOString()
  fs.writeFileSync(file, matter.stringify(o.body.trim() + '\n', { name: o.name, description, version: 1, updatedAt: now }))
  return { path: file, dir, version: 1, updatedAt: now }
}

/** delete one of your own skill folders (`.ode/skills` of the project or home only; a symlink is unlinked, its target kept) */
export function removeSkill(o: { scope: 'user' | 'project'; name: string; cwd: string; home?: string }): void {
  const home = o.home ?? os.homedir()
  checkName(o.name)
  const dir = path.join(scopeDir(o.scope, o.cwd, home), o.name)
  let st: fs.Stats
  try {
    st = fs.lstatSync(dir)
  } catch {
    throw new SkillLibraryError(`No skill folder named "${o.name}" there.`)
  }
  if (st.isSymbolicLink()) return void fs.unlinkSync(dir)
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) throw new SkillLibraryError(`"${o.name}" has no SKILL.md, so it is not a skill; nothing was deleted.`)
  fs.rmSync(dir, { recursive: true, force: true })
}

export interface SkillImportPreview {
  name: string
  description: string
  /** the folder that would be copied */
  dir: string
  files: number
  bytes: number
  /** files that can run code (scripts, binaries): the agent may be told to run them, so look first */
  scripts: string[]
  warnings: string[]
  /** a skill with this name already exists in these layers */
  exists: SkillLayer[]
}

/** accept a skill folder, or its SKILL.md file */
function skillRoot(src: string): string {
  if (!path.isAbsolute(src)) throw new SkillLibraryError('Give an absolute path to a skill folder (or its SKILL.md).')
  let st: fs.Stats
  try {
    st = fs.statSync(src)
  } catch {
    throw new SkillLibraryError(`Nothing at ${src}.`)
  }
  const dir = st.isFile() ? (path.basename(src).toLowerCase() === 'skill.md' ? path.dirname(src) : '') : src
  if (!dir || !fs.existsSync(path.join(dir, 'SKILL.md'))) throw new SkillLibraryError('That is not a skill: a skill folder has a SKILL.md in it.')
  return dir
}

function walkFiles(dir: string): { rel: string; abs: string; size: number; exec: boolean }[] {
  const out: { rel: string; abs: string; size: number; exec: boolean }[] = []
  const walk = (d: string, depth: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue
      const abs = path.join(d, e.name)
      if (e.isDirectory()) {
        if (depth < 6) walk(abs, depth + 1)
      } else if (e.isFile()) {
        const st = fs.statSync(abs)
        out.push({ rel: path.relative(dir, abs), abs, size: st.size, exec: (st.mode & 0o111) !== 0 })
      }
      if (out.length > MAX_FILES) throw new SkillLibraryError(`That folder has more than ${MAX_FILES} files; a skill should be a few text files.`)
    }
  }
  walk(dir, 0)
  return out
}

export function previewSkillImport(src: string, o: { cwd: string; home?: string; dirs?: string[] }): SkillImportPreview {
  const home = o.home ?? os.homedir()
  const dir = skillRoot(src)
  const { data } = matter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))
  const name = String(data.name ?? path.basename(dir))
  const files = walkFiles(dir)
  const bytes = files.reduce((n, f) => n + f.size, 0)
  if (bytes > MAX_BYTES) throw new SkillLibraryError(`That folder is ${(bytes / 1048576).toFixed(1)} MB; the limit is ${MAX_BYTES / 1048576} MB.`)
  const warnings: string[] = []
  if (!SKILL_NAME_RE.test(name)) warnings.push(`The name "${name}" will be saved as "${safeName(name)}".`)
  if (!String(data.description ?? '').trim()) warnings.push('It has no description, so the agent will not know when to use it.')
  const texts = files.filter((f) => /\.(md|txt|json|ya?ml|toml)$/i.test(f.rel) && f.size < 200_000).map((f) => fs.readFileSync(f.abs, 'utf8')).join('\n')
  if (countSecrets(texts) > 0) warnings.push('Some text looks like a key or password.')
  const scripts = files.filter((f) => f.exec || SCRIPT_EXT.has(path.extname(f.rel).toLowerCase())).map((f) => f.rel)
  const exists = listSkillLibrary({ cwd: o.cwd, home, ...(o.dirs ? { dirs: o.dirs } : {}) })
    .filter((s) => s.name === safeName(name))
    .map((s) => s.layer)
  return { name: safeName(name), description: String(data.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 240), dir, files: files.length, bytes, scripts, warnings, exists }
}

const NAME_SKIP = new Set(['md', 'pdf', 'txt', 'json', 'csv', 'png', 'jpg', 'the', 'and', 'for', 'with', 'http', 'https', 'www', 'com'])
/** BL-395: a heading with no ASCII (e.g. Chinese) gave every draft the same name "skill"; use ASCII words from the text, else "from-chat" */
function asciiNameFrom(raw: string): string {
  const words: string[] = []
  for (const w of raw.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    if (NAME_SKIP.has(w) || words.includes(w)) continue
    words.push(w)
    if (words.length === 3) break
  }
  return words.join('-').slice(0, 48)
}

function safeName(n: string) {
  const s = n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return s || 'skill'
}

function copyTree(from: string, to: string) {
  for (const f of walkFiles(from)) {
    const dest = path.join(to, f.rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(f.abs, dest)
    // copies keep the executable bit only for files the preview listed; nothing becomes executable on its own
    fs.chmodSync(dest, f.exec ? 0o755 : 0o644)
  }
}

/** copy a skill folder into your skills (`<scope>/.ode/skills/<name>`); the preview rules apply; `force` replaces a folder of the same name */
export function importSkill(o: { src: string; scope: 'user' | 'project'; cwd: string; home?: string; name?: string; force?: boolean }): { name: string; dir: string; preview: SkillImportPreview } {
  const home = o.home ?? os.homedir()
  const preview = previewSkillImport(o.src, { cwd: o.cwd, home })
  const name = o.name ? (checkName(o.name), o.name) : preview.name
  const dest = path.join(scopeDir(o.scope, o.cwd, home), name)
  if (path.resolve(dest) === path.resolve(preview.dir)) throw new SkillLibraryError('That skill is already in this place.')
  if (fs.existsSync(dest)) {
    if (!o.force) throw new SkillLibraryError(`A skill folder named "${name}" already exists there.`)
    trashSkill({ scope: o.scope, name, cwd: o.cwd, home, reason: 'replaced' })
  }
  fs.mkdirSync(dest, { recursive: true })
  try {
    copyTree(preview.dir, dest)
    // the folder's SKILL.md may carry another name; the loader uses the frontmatter name, so keep both in step
    const file = path.join(dest, 'SKILL.md')
    const parsed = matter(fs.readFileSync(file, 'utf8'))
    if (parsed.data.name !== name) fs.writeFileSync(file, matter.stringify(parsed.content, { ...parsed.data, name }))
    fs.writeFileSync(path.join(dest, '.imported-from'), `${preview.dir}\n`)
  } catch (e) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw e
  }
  return { name, dir: dest, preview }
}

/** copy one skill (by name, as the agent sees it) to `<dest>/<name>/` so you can share the folder; refuses to overwrite unless `force` */
export function exportSkill(o: { name: string; dest: string; cwd: string; home?: string; dirs?: string[]; plugins?: SkillInfo[]; force?: boolean }): { dir: string; files: number } {
  const home = o.home ?? os.homedir()
  if (!path.isAbsolute(o.dest)) throw new SkillLibraryError('Give an absolute folder to export into.')
  const s = listSkillLibrary({ cwd: o.cwd, home, ...(o.dirs ? { dirs: o.dirs } : {}), ...(o.plugins ? { plugins: o.plugins } : {}) }).find((x) => x.name === o.name && x.path && !x.shadowedBy)
  if (!s) throw new SkillLibraryError(`No active skill named "${o.name}".`)
  const out = path.join(o.dest, safeName(s.name.replace(':', '-')))
  if (fs.existsSync(out) && !o.force) throw new SkillLibraryError(`${out} already exists.`)
  if (fs.existsSync(out)) fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  copyTree(path.dirname(s.path), out)
  fs.rmSync(path.join(out, BUILTIN_MARKER), { force: true })
  fs.rmSync(path.join(out, '.imported-from'), { force: true })
  return { dir: out, files: walkFiles(out).length }
}

/** skill folders from other agents that are not in Ode Agent yet (Codex, OpenCode; Claude Code's are read in place already) */
export function scanImportableSkills(o: { cwd: string; home?: string; extraDirs?: string[] }): Array<{ name: string; description: string; dir: string; from: string }> {
  const home = o.home ?? os.homedir()
  const have = new Set(listSkillLibrary({ cwd: o.cwd, home }).map((s) => s.name))
  const sources: Array<[string, string]> = [
    ['Codex', path.join(home, '.codex', 'skills')],
    ['OpenCode', path.join(home, '.config', 'opencode', 'skills')],
    ['OpenCode', path.join(home, '.config', 'opencode', 'skill')],
    ...(o.extraDirs ?? []).map((d): [string, string] => ['Folder', d]),
  ]
  const out: Array<{ name: string; description: string; dir: string; from: string }> = []
  for (const [from, dir] of sources) for (const s of loadSkills([dir])) if (!have.has(s.name)) out.push({ name: s.name, description: s.description, dir: path.dirname(s.path), from })
  return out
}


/** load the default skill dirs (built-ins included) */
export function loadSkillsForSession(o: { cwd: string; home?: string; skillDirs?: string[] }) {
  const home = o.home ?? os.homedir()
  const dirs =
    o.skillDirs ??
    [
      projectSkillsDir(o.cwd),
      path.join(o.cwd, '.claude', 'skills'),
      userSkillsDir(home),
      path.join(home, '.claude', 'skills'),
      ...(builtinSkillsEnabled() ? (syncBuiltinSkills(home), [builtinSkillsDir(home)]) : []),
    ]
  return loadSkills(dirs)
}

/** BL-388: read a skill body for the library viewer (any layer; built-ins from the catalog when off) */
export function viewSkill(o: {
  name: string
  cwd: string
  home?: string
  dirs?: string[]
  plugins?: SkillInfo[]
}): {
  name: string
  description: string
  body: string
  layer: SkillLayer
  enabled: boolean
  editable: boolean
  scope?: 'user' | 'project'
  version?: number
  updatedAt?: string
} {
  const home = o.home ?? os.homedir()
  // BL-395i: plugin skills are named `plugin:skill`; they are only ever read here (found in the library list), never written
  if (!PLUGIN_SKILL_NAME_RE.test(o.name)) checkName(o.name)
  const hit = listSkillLibrary({ cwd: o.cwd, home, ...(o.dirs ? { dirs: o.dirs } : {}), ...(o.plugins ? { plugins: o.plugins } : {}) }).find((s) => s.name === o.name)
  if (!hit) throw new SkillLibraryError(`No skill named "${o.name}" in the library.`)
  if (hit.layer === 'user' || hit.layer === 'project') {
    const d = readSkill({ scope: hit.layer, name: o.name, cwd: o.cwd, home })
    return {
      name: d.name,
      description: d.description,
      body: d.body,
      layer: hit.layer,
      enabled: true,
      editable: true,
      scope: d.scope,
      version: d.version,
      ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}),
    }
  }
  if (hit.layer === 'builtin') {
    const b = BUILTIN_SKILLS.find((x) => x.name === o.name)
    if (!b) throw new SkillLibraryError(`No built-in skill named "${o.name}".`)
    return {
      name: b.name,
      description: b.description,
      body: b.body,
      layer: 'builtin',
      enabled: hit.enabled,
      editable: false,
      version: b.version,
    }
  }
  if (hit.path && fs.existsSync(hit.path)) {
    const parsed = matter(fs.readFileSync(hit.path, 'utf8'))
    const meta = readSkillMeta(hit.path)
    return {
      name: String(parsed.data.name ?? o.name),
      description: String(parsed.data.description ?? hit.description).replace(/\s+/g, ' ').trim(),
      body: String(parsed.content ?? '').replace(/^\n/, ''),
      layer: hit.layer,
      enabled: hit.enabled,
      editable: false,
      ...(meta.version != null ? { version: meta.version } : {}),
      ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
    }
  }
  throw new SkillLibraryError(`No readable body for skill "${o.name}".`)
}
