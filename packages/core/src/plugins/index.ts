/**
 * BL-080 plugin bundles: skills + slash commands + sub-agent roles + MCP servers in one folder.
 * Layout (Claude Code compatible, read as-is):
 *   <root>/.claude-plugin/plugin.json | <root>/.ode-plugin/plugin.json | <root>/plugin.json
 *   <root>/skills/<skill>/SKILL.md   <root>/commands/*.md   <root>/agents/*.md   <root>/.mcp.json
 * Installed plugins live in `~/.ode/plugins/store/<name>/` (a copy pinned at a commit for git sources) and are
 * recorded with a content digest in `~/.ode/plugins/installed.json`. A copy whose files changed after install is
 * not loaded until it is reinstalled or re-pinned.
 */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import matter from 'gray-matter'
import { parseRoleFile, type AgentRole } from '../agents/roles'
import { loadSkills, type SkillInfo } from '../instructions/system-prompt'
import type { McpServerConfig } from '../mcp/config'
import { HOOK_EVENTS, mergeHooks, type HooksConfig } from '../hooks'
import { readSettingsText } from '../settings-text'
import { assertNoEscapingSymlinks, withPluginRoot } from './symlinks'
import { assertRemoteAllowed } from '../enterprise/egress'

const run = promisify(execFile)

export class PluginError extends Error {}

export interface PluginManifest {
  name: string
  version?: string
  description?: string
  author?: string | { name?: string; email?: string; url?: string }
  homepage?: string
  repository?: string
  license?: string
  keywords?: string[]
  /** extra skill folders (relative, `./…`); `skills/` is always read */
  skills?: string | string[]
  /** extra command folders or files; `commands/` is always read */
  commands?: string | string[]
  /** extra agent folders or files; `agents/` is always read */
  agents?: string | string[]
  /** inline servers or a path to a JSON file with `mcpServers`; `.mcp.json` at the root is always read */
  mcpServers?: string | Record<string, McpServerConfig>
  /** inline hooks config or a path to a JSON file (`hooks/hooks.json` is always read); run only once trusted (BL-080c) */
  hooks?: unknown
  /** ours: example prompts for the extensions page */
  examples?: string[]
  /** ours: env vars the plugin needs (accounts / API keys), checked by name only */
  requires?: { env?: string[] }
}

export const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

const MANIFEST_PATHS = ['.claude-plugin/plugin.json', '.ode-plugin/plugin.json', 'plugin.json']

/** Read and validate a plugin's manifest. */
export function readPluginManifest(root: string): { manifest: PluginManifest; file: string; layout: 'claude' | 'agent' } {
  for (const rel of MANIFEST_PATHS) {
    const file = path.join(root, rel)
    if (!fs.existsSync(file)) continue
    let raw: unknown
    try {
      raw = JSON.parse(readSettingsText(file))
    } catch (e: any) {
      throw new PluginError(`Invalid JSON in ${file}: ${e?.message ?? e}`)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PluginError(`${file}: the manifest must be a JSON object`)
    const m = raw as PluginManifest
    if (typeof m.name !== 'string' || !PLUGIN_NAME_RE.test(m.name)) throw new PluginError(`${file}: "name" must be kebab-case (lowercase letters, digits, dashes)`)
    for (const k of ['version', 'description', 'homepage', 'repository', 'license'] as const)
      if (m[k] !== undefined && typeof m[k] !== 'string') throw new PluginError(`${file}: "${k}" must be a string`)
    for (const k of ['skills', 'commands', 'agents'] as const) for (const p of asList(m[k])) insideRoot(root, p, file, k)
    if (typeof m.mcpServers === 'string') insideRoot(root, m.mcpServers, file, 'mcpServers')
    return { manifest: m, file, layout: rel.startsWith('.claude-plugin') ? 'claude' : 'agent' }
  }
  throw new PluginError(`No plugin manifest in ${root} (expected ${MANIFEST_PATHS.join(', ')})`)
}

function asList(v: unknown): string[] {
  return typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** a manifest path must be relative and stay inside the plugin */
function insideRoot(root: string, rel: string, file: string, key: string): string {
  const abs = path.resolve(root, rel)
  if (path.isAbsolute(rel) || (abs !== path.resolve(root) && !abs.startsWith(path.resolve(root) + path.sep)))
    throw new PluginError(`${file}: "${key}" path ${rel} must be relative and inside the plugin`)
  return abs
}

export interface PluginCommand {
  /** `plugin:name` for plugin commands, `name` for project/user ones */
  name: string
  description: string
  argumentHint?: string
  /** the prompt template */
  body: string
  path: string
  plugin?: string
}

export interface PluginContents {
  name: string
  root: string
  manifest: PluginManifest
  layout: 'claude' | 'agent'
  /** skills named `plugin:skill` */
  skills: SkillInfo[]
  commands: PluginCommand[]
  /** roles named `plugin-role` (role names can't hold `:`) */
  agents: AgentRole[]
  /** servers keyed `plugin:server`, with ${CLAUDE_PLUGIN_ROOT} / ${PLUGIN_ROOT} expanded */
  mcpServers: Record<string, McpServerConfig>
  hasHooks: boolean
  /** BL-080c: every hook command the plugin ships (unsupported events included, flagged) */
  hookCommands: PluginHookCommand[]
  /** BL-080c: the plugin's hooks for the runner (each tagged with the plugin and its root in env) */
  hooks: HooksConfig
  /** BL-080c: the user trusted these exact files, so the hooks run (`--plugin-dir` folders count as trusted) */
  hooksTrusted: boolean
  /** required env vars that are not set */
  missingEnv: string[]
  errors: string[]
}

/** Read a command file (`commands/<name>.md`, frontmatter: description, argument-hint). */
export function parseCommandFile(file: string, name: string, plugin?: string): PluginCommand | undefined {
  try {
    const { data, content } = matter(fs.readFileSync(file, 'utf8'))
    const body = content.trim()
    if (!body) return undefined
    let description = String(data.description ?? '').replace(/\s+/g, ' ').trim()
    if (!description) description = body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120)
    const hint = data['argument-hint'] ?? data.argumentHint
    return { name, description, ...(hint ? { argumentHint: String(hint) } : {}), body, path: file, ...(plugin ? { plugin } : {}) }
  } catch {
    return undefined
  }
}

/** `*.md` in a folder (one level of sub-folders becomes `sub:name`), or a single file */
function commandFiles(target: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  let st: fs.Stats
  try {
    st = fs.statSync(target)
  } catch {
    return out
  }
  if (st.isFile()) return target.endsWith('.md') ? [[path.basename(target, '.md'), target]] : out
  const walk = (dir: string, prefix: string, depth: number) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory() && depth < 1) walk(p, `${prefix}${e.name}:`, depth + 1)
      else if (e.isFile() && e.name.endsWith('.md')) out.push([prefix + e.name.slice(0, -3), p])
    }
  }
  walk(target, '', 0)
  return out
}

/** Load commands from folders in precedence order (first name wins). */
export function loadCommandDirs(dirs: string[], plugin?: string): PluginCommand[] {
  const seen = new Set<string>()
  const out: PluginCommand[] = []
  for (const d of dirs)
    for (const [n, file] of commandFiles(d)) {
      const name = plugin ? `${plugin}:${n}` : n
      if (seen.has(name)) continue
      const c = parseCommandFile(file, name, plugin)
      if (c) {
        seen.add(name)
        out.push(c)
      }
    }
  return out
}

/** Project and user command folders (`.ode/commands`, `.claude/commands`), project first. */
export function defaultCommandDirs(cwd: string, home = os.homedir()) {
  return [path.join(cwd, '.ode', 'commands'), path.join(cwd, '.claude', 'commands'), path.join(home, '.ode', 'commands'), path.join(home, '.claude', 'commands')]
}

/** Fill a command template: `$ARGUMENTS`, `$1`…`$9`; without placeholders the arguments are appended. */
export function expandCommand(cmd: PluginCommand, args: string): string {
  const parts = splitArgs(args)
  let used = false
  let text = cmd.body.replace(/\$ARGUMENTS\b/g, () => ((used = true), args.trim()))
  text = text.replace(/\$([1-9])\b/g, (_m, i: string) => ((used = true), parts[Number(i) - 1] ?? ''))
  if (!used && args.trim()) text += `\n\nARGUMENTS: ${args.trim()}`
  return text
}

function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/** Everything a plugin folder contributes (nothing is executed). */
export function inspectPlugin(root: string, o: { disabledSkills?: string[]; env?: NodeJS.ProcessEnv } = {}): PluginContents {
  assertNoEscapingSymlinks(root, (msg) => new PluginError(msg))
  const { manifest, layout } = readPluginManifest(root)
  const name = manifest.name
  const errors: string[] = []
  const off = new Set(o.disabledSkills ?? [])
  const skillDirs = [path.join(root, 'skills'), ...asList(manifest.skills).map((p) => path.resolve(root, p))]
  const skills = loadSkills([...new Set(skillDirs)])
    .map((s) => ({ ...s, name: `${name}:${s.name}`, plugin: name }))
    .filter((s) => !off.has(s.name.slice(name.length + 1)))
  const commands = loadCommandDirs([...new Set([path.join(root, 'commands'), ...asList(manifest.commands).map((p) => path.resolve(root, p))])], name)
  const agents: AgentRole[] = []
  for (const [n, file] of [...new Set([path.join(root, 'agents'), ...asList(manifest.agents).map((p) => path.resolve(root, p))])].flatMap(commandFiles)) {
    if (n.includes(':')) continue
    const r = parseRoleFile(file, 'user')
    if (typeof r === 'string') {
      errors.push(r)
      continue
    }
    const full = `${name}-${r.name}`.slice(0, 40)
    agents.push({ ...r, name: full })
  }
  const servers: Record<string, McpServerConfig> = {}
  const addServers = (file: string) => {
    try {
      const j = JSON.parse(readSettingsText(file))
      Object.assign(servers, j?.mcpServers && typeof j.mcpServers === 'object' ? j.mcpServers : j)
    } catch (e: any) {
      errors.push(`${file}: ${e?.message ?? e}`)
    }
  }
  if (fs.existsSync(path.join(root, '.mcp.json'))) addServers(path.join(root, '.mcp.json'))
  if (typeof manifest.mcpServers === 'string') addServers(path.resolve(root, manifest.mcpServers))
  else if (manifest.mcpServers && typeof manifest.mcpServers === 'object') Object.assign(servers, manifest.mcpServers)
  const mcpServers: Record<string, McpServerConfig> = {}
  for (const [k, v] of Object.entries(servers)) if (v && typeof v === 'object') mcpServers[`${name}:${k}`] = withPluginRoot(v, root)
  const env = o.env ?? process.env
  const missingEnv = (manifest.requires?.env ?? []).filter((k) => typeof k === 'string' && !env[k])
  const hookSrc = readHookSources(root, manifest)
  errors.push(...hookSrc.errors)
  const hookCommands = hookCommandsOf(hookSrc.sources)
  const hooks = hooksConfigOf(hookSrc.sources, name, root)
  const hasHooks = manifest.hooks !== undefined || fs.existsSync(path.join(root, 'hooks', 'hooks.json'))
  return { name, root, manifest, layout, skills, commands, agents, mcpServers, hasHooks, hookCommands, hooks, hooksTrusted: false, missingEnv, errors }
}

// ---------------------------------------------------------------------------------------------------------------
// digest

/** sha256 over every file (sorted relative path, kind, content); `.git` is skipped. Format `sha256:<hex>`. */
export function pluginDigest(root: string): string {
  const h = crypto.createHash('sha256')
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name === '.git') continue
      const p = path.join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) h.update(`L\0${r}\0${fs.readlinkSync(p)}\n`)
      else if (e.isDirectory()) {
        h.update(`D\0${r}\n`)
        walk(p, r)
      } else if (e.isFile()) h.update(`F\0${r}\0${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}\n`)
    }
  }
  walk(root, '')
  return `sha256:${h.digest('hex')}`
}

// ---------------------------------------------------------------------------------------------------------------
// registry

export interface InstalledPlugin {
  name: string
  version?: string
  source: { type: 'path'; path: string } | { type: 'git'; url: string; ref?: string }
  /** pinned commit (git sources) */
  commit?: string
  digest: string
  installedAt: string
  enabled: boolean
  /** skill names (without the plugin prefix) turned off */
  disabledSkills: string[]
  /** BL-080e: installed as `name@<marketplace>` */
  marketplace?: string
  /** BL-080c: the user trusted the plugin's hooks for this content digest; any other digest means "changed" */
  hooksTrust?: { digest: string; at: string }
}

interface Registry {
  version: 1
  plugins: Record<string, InstalledPlugin>
}

export const pluginsHome = (home = os.homedir()) => path.join(home, '.ode', 'plugins')
const registryFile = (home: string) => path.join(pluginsHome(home), 'installed.json')
export const pluginDir = (home: string, name: string) => path.join(pluginsHome(home), 'store', name)

function readRegistry(home: string): Registry {
  try {
    const j = JSON.parse(fs.readFileSync(registryFile(home), 'utf8'))
    if (j && typeof j.plugins === 'object') return { version: 1, plugins: j.plugins }
  } catch {
    /* none yet */
  }
  return { version: 1, plugins: {} }
}

function writeRegistry(home: string, r: Registry) {
  fs.mkdirSync(pluginsHome(home), { recursive: true })
  const tmp = registryFile(home) + `.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n')
  fs.renameSync(tmp, registryFile(home))
}

export type PluginStatus = 'enabled' | 'disabled' | 'modified' | 'missing' | 'invalid'

export interface PluginListing extends InstalledPlugin {
  dir: string
  status: PluginStatus
  /** why it is modified / missing / invalid */
  problem?: string
  contents?: PluginContents
  /** BL-080c: do this plugin's hooks run? */
  hooks: PluginHooksState
}

/** Installed plugins with their state (digest is re-checked). */
export function listPlugins(home = os.homedir(), o: { env?: NodeJS.ProcessEnv } = {}): PluginListing[] {
  const reg = readRegistry(home)
  return Object.values(reg.plugins)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => {
      const dir = pluginDir(home, p.name)
      const base = { ...p, disabledSkills: p.disabledSkills ?? [], dir, hooks: (p.hooksTrust ? (p.hooksTrust.digest === p.digest ? 'trusted' : 'changed') : 'none') as PluginHooksState }
      if (!fs.existsSync(dir)) return { ...base, status: 'missing' as const, problem: `${dir} is gone; reinstall it` }
      const actual = pluginDigest(dir)
      if (actual !== p.digest) return { ...base, status: 'modified' as const, problem: `files changed since install (digest ${actual.slice(0, 19)}… ≠ ${p.digest.slice(0, 19)}…); reinstall or run \`agent plugin update ${p.name}\`` }
      try {
        const c = inspectPlugin(dir, { disabledSkills: base.disabledSkills, env: o.env })
        const hooks = pluginHooksState(p, c)
        const contents = { ...c, hooksTrusted: hooks === 'trusted' }
        return { ...base, hooks, status: p.enabled ? ('enabled' as const) : ('disabled' as const), contents }
      } catch (e: any) {
        return { ...base, status: 'invalid' as const, problem: e?.message ?? String(e) }
      }
    })
}

export function isGitSource(src: string) {
  return /^(https?|ssh|git|file):\/\//.test(src) || /^[\w.-]+@[\w.-]+:/.test(src) || /\.git(#.*)?$/.test(src)
}

/** BL-080b: install / update progress, in order (git sources add `fetch` + `checkout`). */
export type InstallStep = 'fetch' | 'checkout' | 'read' | 'copy' | 'verify' | 'save'
export const INSTALL_STEPS: Array<{ step: InstallStep; label: string }> = [
  { step: 'fetch', label: 'Fetch source' },
  { step: 'checkout', label: 'Pin commit' },
  { step: 'read', label: 'Read manifest' },
  { step: 'copy', label: 'Copy files' },
  { step: 'verify', label: 'Verify digest' },
  { step: 'save', label: 'Install' },
]
export interface InstallProgress {
  step: InstallStep
  /** a short human line ("Cloning https://…", "12 files", "sha256:…") */
  message: string
}

export interface InstallOptions {
  home?: string
  /** a local folder or a git URL (`url#ref` also works) */
  source: string
  /** git branch / tag / commit to pin (default: the remote HEAD) */
  ref?: string
  /** expected `sha256:…` content digest; install fails on a mismatch */
  digest?: string
  /** replace an installed plugin with the same name (keeps its enabled state and skill toggles) */
  force?: boolean
  /** base path for a relative local source */
  cwd?: string
  /** called as each step starts */
  onProgress?(p: InstallProgress): void
  /** BL-080e: the marketplace the source was resolved from (recorded; kept by update) */
  marketplace?: string
  /** BL-080e: fail unless the manifest's name is this (a marketplace entry must ship the plugin it names) */
  expectName?: string
  /** BL-080c: trust the hooks of exactly what gets installed (the caller showed the commands, e.g. from previewPlugin) */
  trustHooks?: boolean
}

async function git(args: string[], cwd?: string) {
  const { stdout } = await run('git', args, { cwd, timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' }, maxBuffer: 16 << 20 })
  return stdout.trim()
}

/** Split `url#ref` and check a source before anything runs. */
export function parsePluginSource(source: string, ref?: string, cwd = process.cwd()): { git: boolean; src: string; ref?: string } {
  let src = source.trim()
  if (!src) throw new PluginError('Give a plugin folder or a git URL')
  if (isGitSource(src)) {
    const hash = src.lastIndexOf('#')
    if (hash > 0 && !/^[\w.-]+@/.test(src.slice(hash + 1))) {
      ref ??= src.slice(hash + 1)
      src = src.slice(0, hash)
    }
    if (src.startsWith('-') || /^ext::/i.test(src)) throw new PluginError(`Refusing git source ${src}`)
    if (ref && (ref.startsWith('-') || !/^[\w./-]+$/.test(ref))) throw new PluginError(`Invalid ref ${ref}`)
    return { git: true, src, ...(ref ? { ref } : {}) }
  }
  return { git: false, src: path.resolve(cwd, src.replace(/^~(?=$|\/)/, os.homedir())) }
}

/** Fetch a source into `tmpRoot/staged` (git: clone + checkout; folder: copy) and read its manifest. Nothing is installed. */
async function stageSource(o: InstallOptions, tmpRoot: string) {
  const step = (s: InstallStep, message: string) => o.onProgress?.({ step: s, message })
  const parsed = parsePluginSource(o.source, o.ref, o.cwd)
  let from: string
  let source: InstalledPlugin['source']
  let commit: string | undefined
  if (parsed.git) {
    const { src, ref } = parsed
    from = path.join(tmpRoot, 'clone')
    try {
      step('fetch', `Cloning ${src}`)
      await assertRemoteAllowed(src)
      await git(['-c', 'protocol.ext.allow=never', 'clone', '--quiet', '--no-recurse-submodules', '--', src, from])
      step('checkout', ref ? `Checking out ${ref}` : 'Using the default branch')
      if (ref) await git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', ref, '--'], from)
      commit = await git(['rev-parse', 'HEAD'], from)
    } catch (e: any) {
      throw new PluginError(`git ${ref ? `${src} @ ${ref}` : src}: ${String(e?.stderr || e?.message || e).trim().split('\n').pop()}`)
    }
    source = { type: 'git', url: src, ...(ref ? { ref } : {}) }
  } else {
    from = parsed.src
    step('fetch', `Reading ${from}`)
    if (!fs.existsSync(from) || !fs.statSync(from).isDirectory()) throw new PluginError(`No plugin folder at ${from}`)
    source = { type: 'path', path: from }
  }
  step('read', 'Reading the manifest')
  assertNoEscapingSymlinks(from, (msg) => new PluginError(msg))
  const { manifest } = readPluginManifest(from)
  if (o.expectName && manifest.name !== o.expectName) throw new PluginError(`The marketplace lists ${o.expectName}, but its plugin.json is named ${manifest.name}`)
  const staged = path.join(tmpRoot, 'staged')
  let files = 0
  step('copy', `Copying ${manifest.name}`)
  fs.cpSync(from, staged, { recursive: true, verbatimSymlinks: true, filter: (s) => path.basename(s) !== '.git' && (fs.lstatSync(s).isDirectory() || ++files > 0) })
  assertNoEscapingSymlinks(staged, (msg) => new PluginError(msg))
  step('verify', `${files} file${files === 1 ? '' : 's'}; computing the digest`)
  const digest = pluginDigest(staged)
  if (o.digest && o.digest.trim() !== digest) throw new PluginError(`Digest mismatch for ${manifest.name}: expected ${o.digest.trim()}, got ${digest}`)
  // contents must parse before anything is replaced
  const contents = inspectPlugin(staged)
  return { manifest, staged, digest, source, commit, contents, files }
}

/** A hook command a plugin ships (from `hooks/hooks.json` or the manifest's `hooks`), for the trust prompt. */
export interface PluginHookCommand {
  event: string
  matcher?: string
  command: string
  /** false for events this agent doesn't run (e.g. Notification, PreCompact) */
  supported?: false
}

/** the raw hooks objects a plugin ships: `hooks/hooks.json`, then the manifest's `hooks` (inline or a file) */
function readHookSources(root: string, manifest?: PluginManifest): { sources: unknown[]; errors: string[] } {
  const sources: unknown[] = []
  const errors: string[] = []
  const unwrap = (j: unknown) => {
    const h = (j as { hooks?: unknown })?.hooks ?? j
    if (h && typeof h === 'object' && !Array.isArray(h)) sources.push(h)
  }
  const readFile = (file: string) => {
    try {
      unwrap(JSON.parse(readSettingsText(file)))
    } catch (e: any) {
      errors.push(`${file}: ${e?.message ?? e}`)
    }
  }
  const file = path.join(root, 'hooks', 'hooks.json')
  if (fs.existsSync(file)) readFile(file)
  const m = manifest?.hooks
  if (typeof m === 'string') {
    let abs: string | undefined
    try {
      abs = insideRoot(root, m, 'plugin.json', 'hooks')
    } catch (e: any) {
      errors.push(e?.message ?? String(e))
    }
    if (abs && path.resolve(abs) !== path.resolve(file)) readFile(abs)
  } else if (m && typeof m === 'object') unwrap(m)
  return { sources, errors }
}

const SUPPORTED = new Set<string>(HOOK_EVENTS)

function hookCommandsOf(sources: unknown[]): PluginHookCommand[] {
  const out: PluginHookCommand[] = []
  for (const hooks of sources)
    for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
      if (!Array.isArray(groups)) continue
      for (const g of groups as Array<{ matcher?: unknown; hooks?: unknown }>) {
        const list = Array.isArray(g?.hooks) ? g.hooks : []
        for (const h of list as Array<{ command?: unknown }>)
          if (typeof h?.command === 'string')
            out.push({ event, ...(typeof g.matcher === 'string' && g.matcher ? { matcher: g.matcher } : {}), command: h.command, ...(SUPPORTED.has(event) ? {} : { supported: false as const }) })
      }
    }
  return out.slice(0, 50)
}

/** runner config: each hook tagged with its plugin; CLAUDE_PLUGIN_ROOT / ODE_PLUGIN_ROOT are set in its env so the shell expands `${CLAUDE_PLUGIN_ROOT}` */
function hooksConfigOf(sources: unknown[], name: string, root: string): HooksConfig {
  const cfg: HooksConfig = {}
  for (const src of sources) mergeHooks(cfg, src)
  const env = { CLAUDE_PLUGIN_ROOT: root, ODE_PLUGIN_ROOT: root }
  for (const ev of HOOK_EVENTS)
    for (const m of cfg[ev] ?? [])
      m.hooks = m.hooks.map((h) => ({ type: 'command' as const, command: h.command, ...(typeof h.timeout === 'number' ? { timeout: h.timeout } : {}), plugin: name, env }))
  return cfg
}

/** The commands a plugin's hooks would run (nothing is executed). */
export function pluginHookCommands(root: string, manifest?: PluginManifest): PluginHookCommand[] {
  return hookCommandsOf(readHookSources(root, manifest).sources)
}

/** BL-080c: whether an installed plugin's hooks run. `changed` = trusted once, but the files differ now (e.g. after an update). */
export type PluginHooksState = 'none' | 'untrusted' | 'trusted' | 'changed'

export function pluginHooksState(p: Pick<InstalledPlugin, 'digest' | 'hooksTrust'>, contents?: Pick<PluginContents, 'hookCommands'>): PluginHooksState {
  if (!contents?.hookCommands.length) return 'none'
  if (!p.hooksTrust) return 'untrusted'
  return p.hooksTrust.digest === p.digest ? 'trusted' : 'changed'
}

/** BL-080c: hooks of the plugins whose hooks are trusted, merged for a session's HookRunner. */
export function pluginHooks(ps: PluginContents[]): HooksConfig {
  const out: HooksConfig = {}
  for (const p of ps) {
    if (!p.hooksTrusted) continue
    for (const ev of HOOK_EVENTS) for (const m of p.hooks?.[ev] ?? []) (out[ev] ??= []).push(m)
  }
  return out
}

export interface PluginPreview {
  name: string
  version?: string
  source: InstalledPlugin['source']
  commit?: string
  digest: string
  files: number
  contents: PluginContents
  hookCommands: PluginHookCommand[]
  /** the installed record with the same name, if any (install would need force / update) */
  installed?: InstalledPlugin
}

/** BL-080b: fetch and inspect a source without installing it (what the install dialog shows). */
export async function previewPlugin(o: InstallOptions): Promise<PluginPreview> {
  const home = o.home ?? os.homedir()
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plugin-'))
  try {
    const st = await stageSource(o, tmpRoot)
    const installed = readRegistry(home).plugins[st.manifest.name]
    return {
      name: st.manifest.name,
      ...(st.manifest.version ? { version: st.manifest.version } : {}),
      source: st.source,
      ...(st.commit ? { commit: st.commit } : {}),
      digest: st.digest,
      files: st.files,
      contents: { ...st.contents, root: '' },
      hookCommands: pluginHookCommands(st.staged, st.manifest),
      ...(installed ? { installed } : {}),
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

/** Install a plugin into the store, pinned (git: at a commit) and recorded with its digest. */
export async function installPlugin(o: InstallOptions): Promise<InstalledPlugin & { replaced: boolean; previousVersion?: string; previousCommit?: string }> {
  const home = o.home ?? os.homedir()
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plugin-'))
  try {
    const { manifest, staged, digest, source, commit, contents } = await stageSource(o, tmpRoot)
    const reg = readRegistry(home)
    const prev = reg.plugins[manifest.name]
    if (prev && !o.force) throw new PluginError(`${manifest.name} is already installed (use update, or --force to replace it)`)
    o.onProgress?.({ step: 'save', message: prev ? `Replacing ${manifest.name}${prev.version ? ` v${prev.version}` : ''}` : `Installing ${manifest.name}` })
    const dest = pluginDir(home, manifest.name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const old = dest + `.old-${process.pid}`
    if (fs.existsSync(dest)) fs.renameSync(dest, old)
    try {
      fs.cpSync(staged, dest, { recursive: true, verbatimSymlinks: true })
    } catch (e) {
      fs.rmSync(dest, { recursive: true, force: true })
      if (fs.existsSync(old)) fs.renameSync(old, dest)
      throw e
    }
    fs.rmSync(old, { recursive: true, force: true })
    const rec: InstalledPlugin = {
      name: manifest.name,
      ...(manifest.version ? { version: manifest.version } : {}),
      source,
      ...(commit ? { commit } : {}),
      digest,
      installedAt: new Date().toISOString(),
      enabled: prev?.enabled ?? true,
      disabledSkills: prev?.disabledSkills ?? [],
      ...(o.marketplace ? { marketplace: o.marketplace } : {}),
      ...(o.trustHooks && contents.hookCommands.length ? { hooksTrust: { digest, at: new Date().toISOString() } } : prev?.hooksTrust ? { hooksTrust: prev.hooksTrust } : {}),
    }
    reg.plugins[manifest.name] = rec
    writeRegistry(home, reg)
    return { ...rec, replaced: !!prev, ...(prev?.version ? { previousVersion: prev.version } : {}), ...(prev?.commit ? { previousCommit: prev.commit } : {}) }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

/** Reinstall from the recorded source (git: the same ref, or the remote HEAD when none was pinned). */
export async function updatePlugin(name: string, o: { home?: string; ref?: string; onProgress?(p: InstallProgress): void; trustHooks?: boolean } = {}) {
  const home = o.home ?? os.homedir()
  const p = readRegistry(home).plugins[name]
  if (!p) throw new PluginError(`${name} is not installed`)
  const source = p.source.type === 'git' ? p.source.url : p.source.path
  const ref = o.ref ?? (p.source.type === 'git' ? p.source.ref : undefined)
  return installPlugin({ home, source, ref, force: true, onProgress: o.onProgress, trustHooks: o.trustHooks, ...(p.marketplace ? { marketplace: p.marketplace } : {}) })
}

function mutate(home: string, name: string, f: (p: InstalledPlugin) => void): InstalledPlugin {
  const reg = readRegistry(home)
  const p = reg.plugins[name]
  if (!p) throw new PluginError(`${name} is not installed`)
  p.disabledSkills ??= []
  f(p)
  writeRegistry(home, reg)
  return p
}

export function setPluginEnabled(name: string, enabled: boolean, home = os.homedir()) {
  return mutate(home, name, (p) => void (p.enabled = enabled))
}

/** Turn one of a plugin's skills on or off (`skill` without the plugin prefix). */
export function setPluginSkillEnabled(name: string, skill: string, enabled: boolean, home = os.homedir()) {
  const short = skill.startsWith(`${name}:`) ? skill.slice(name.length + 1) : skill
  const dir = pluginDir(home, name)
  if (fs.existsSync(dir)) {
    const known = loadSkills([path.join(dir, 'skills')]).map((s) => s.name)
    if (known.length && !known.includes(short)) throw new PluginError(`${name} has no skill "${short}" (skills: ${known.join(', ')})`)
  }
  return mutate(home, name, (p) => {
    const s = new Set(p.disabledSkills)
    if (enabled) s.delete(short)
    else s.add(short)
    p.disabledSkills = [...s].sort()
  })
}

/**
 * BL-080c: let an installed plugin's hooks run. Trust is pinned to the current content digest, so an update or any
 * change to the files needs a new trust. `digest` (what the user reviewed) must match when given.
 */
export function trustPluginHooks(name: string, home = os.homedir(), o: { digest?: string } = {}): InstalledPlugin & { hookCommands: PluginHookCommand[] } {
  const p = listPlugins(home).find((x) => x.name === name)
  if (!p) throw new PluginError(`${name} is not installed`)
  if (!p.contents) throw new PluginError(`${name} can't be trusted while it is ${p.status}${p.problem ? `: ${p.problem}` : ''}`)
  if (!p.contents.hookCommands.length) throw new PluginError(`${name} ships no hooks`)
  if (o.digest && o.digest.trim() !== p.digest) throw new PluginError(`${name} changed since you reviewed it (now ${p.digest.slice(0, 19)}…); review its hooks again`)
  const rec = mutate(home, name, (r) => void (r.hooksTrust = { digest: r.digest, at: new Date().toISOString() }))
  return { ...rec, hookCommands: p.contents.hookCommands }
}

/** BL-080c: stop running an installed plugin's hooks. */
export function untrustPluginHooks(name: string, home = os.homedir()): InstalledPlugin {
  return mutate(home, name, (r) => void delete r.hooksTrust)
}

/** Uninstall: removes the store copy and the registry entry. */
export function removePlugin(name: string, home = os.homedir()) {
  const reg = readRegistry(home)
  if (!reg.plugins[name]) throw new PluginError(`${name} is not installed`)
  delete reg.plugins[name]
  writeRegistry(home, reg)
  fs.rmSync(pluginDir(home, name), { recursive: true, force: true })
}

// ---------------------------------------------------------------------------------------------------------------
// resolving what a session gets

export interface ResolvedPlugins {
  plugins: PluginContents[]
  skipped: Array<{ name: string; reason: string }>
}

/** `enabledPlugins` keys may carry a marketplace (`name@market`, Claude Code style); match by name. */
function workspaceSwitch(map: Record<string, boolean> | undefined, name: string): boolean | undefined {
  if (!map) return undefined
  let v: boolean | undefined
  for (const [k, on] of Object.entries(map)) if (k === name || k.startsWith(`${name}@`)) v = !!on
  return v
}

/**
 * Plugins for one session: installed + enabled (a workspace's `enabledPlugins` overrides the global switch), then
 * `dirs` loaded in place (like `--plugin-dir`; not installed, not digest-checked). A name is used once.
 */
export function resolvePlugins(o: { home?: string; dirs?: string[]; enabledPlugins?: Record<string, boolean>; only?: string[]; env?: NodeJS.ProcessEnv } = {}): ResolvedPlugins {
  const home = o.home ?? os.homedir()
  const plugins: PluginContents[] = []
  const skipped: ResolvedPlugins['skipped'] = []
  const seen = new Set<string>()
  for (const d of o.dirs ?? []) {
    try {
      // a --plugin-dir folder is the user's own pick for this run (like project settings), so its hooks run
      const c = { ...inspectPlugin(path.resolve(d), { env: o.env }), hooksTrusted: true }
      if (seen.has(c.name)) skipped.push({ name: c.name, reason: `duplicate name (${d})` })
      else {
        seen.add(c.name)
        plugins.push(c)
      }
    } catch (e: any) {
      skipped.push({ name: path.basename(d), reason: e?.message ?? String(e) })
    }
  }
  for (const p of listPlugins(home, { env: o.env })) {
    if (seen.has(p.name)) {
      skipped.push({ name: p.name, reason: 'a --plugin-dir copy is used instead' })
      continue
    }
    const ws = workspaceSwitch(o.enabledPlugins, p.name)
    if (p.status === 'modified' || p.status === 'missing' || p.status === 'invalid') skipped.push({ name: p.name, reason: p.problem ?? p.status })
    else if (o.only && !o.only.includes(p.name)) skipped.push({ name: p.name, reason: 'not selected for this session' })
    else if (ws === false) skipped.push({ name: p.name, reason: 'off in this workspace' })
    else if (!p.enabled && ws !== true) skipped.push({ name: p.name, reason: 'disabled' })
    else if (p.contents) {
      seen.add(p.name)
      plugins.push(p.contents)
    }
  }
  return { plugins, skipped }
}

export const pluginSkills = (ps: PluginContents[]) => ps.flatMap((p) => p.skills)
export const pluginCommands = (ps: PluginContents[]) => ps.flatMap((p) => p.commands)
export const pluginAgents = (ps: PluginContents[]) => ps.flatMap((p) => p.agents)
export const pluginMcpServers = (ps: PluginContents[]): Record<string, McpServerConfig> => Object.assign({}, ...ps.map((p) => p.mcpServers))
