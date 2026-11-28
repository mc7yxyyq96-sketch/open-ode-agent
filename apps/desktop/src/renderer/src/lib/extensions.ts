// BL-081 Extensions page: one catalog over plugins, skills, MCP servers and sub-agent roles (pure, tested).
import { t as tr, tn } from '../i18n'
import { pluginError } from './plugin-errors'
import type { McpResponse, PluginOp, PluginOpStep, PluginPreviewResponse, PluginSummary, PluginsResponse, RoleSummary, SkillSummary } from '@ode/server'

export type ExtKind = 'plugin' | 'skill' | 'mcp' | 'agent'
export type ExtCategory = 'all' | 'plugins' | 'skills' | 'mcp' | 'agents'
export type ExtTone = 'ok' | 'off' | 'warn' | 'err' | 'busy'

export const CATEGORIES: Array<{ id: ExtCategory; label: string; kind?: ExtKind }> = [
  { id: 'all', label: 'All' },
  { id: 'plugins', label: 'Plugins', kind: 'plugin' },
  { id: 'skills', label: 'Skills', kind: 'skill' },
  { id: 'mcp', label: 'MCP servers', kind: 'mcp' },
  { id: 'agents', label: 'Agents', kind: 'agent' },
]

export interface ExtItem {
  /** `${kind}:${name}` */
  id: string
  kind: ExtKind
  name: string
  /** human title ("shop-tools" → "Shop Tools"; skills keep their name after the plugin prefix) */
  title: string
  description: string
  /** where it comes from: "Plugin · shop-tools", "Project", "User", "Built-in" */
  origin: string
  /** owning plugin, if any */
  plugin?: string
  tone: ExtTone
  status: string
  /** small facts for the card footer: "3 skills", "12 tools" */
  facts: string[]
  keywords: string[]
}

/** "shop-tools" → "Shop Tools", "docs_kit" → "Docs Kit" */
export function displayName(name: string) {
  const base = name.includes(':') ? name.slice(name.indexOf(':') + 1) : name
  return base
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ')
}

/** Two letters for the avatar: "shop-tools" → "ST", "explore" → "EX" */
export function monogram(name: string) {
  const parts = displayName(name).split(' ').filter(Boolean)
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase()
  return (parts[0] ?? '?').slice(0, 2).toUpperCase()
}

/** Stable tint index 1..6 (maps to the --tint-N tokens) so a plugin keeps its colour everywhere. */
export function tintOf(name: string) {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return (h % 6) + 1
}

/** Count facts on the cards ("3 skills"); forms are catalogue keys (test/i18n.test.ts). */
export const PLURAL_FORMS = {
  skill: ['{n} skill', '{n} skills'],
  command: ['{n} command', '{n} commands'],
  agent: ['{n} agent', '{n} agents'],
  'MCP server': ['{n} MCP server', '{n} MCP servers'],
  hook: ['{n} hook', '{n} hooks'],
  tool: ['{n} tool', '{n} tools'],
  file: ['{n} file', '{n} files'],
} as const
const plural = (n: number, w: keyof typeof PLURAL_FORMS) => tn(n, PLURAL_FORMS[w][0], PLURAL_FORMS[w][1])

/** Plugin state for the badge and the detail banner. */
export function pluginState(p: PluginSummary, res?: Pick<PluginsResponse, 'loaded' | 'skipped'>): { tone: ExtTone; label: string; note?: string } {
  if (p.status === 'modified') return { tone: 'err', label: tr('Modified'), note: p.problem ?? tr('The installed copy changed since install, so it is not loaded. Reinstall or update it.') }
  if (p.status === 'missing') return { tone: 'err', label: tr('Missing'), note: p.problem ?? tr('The installed files are gone. Reinstall it.') }
  if (p.status === 'invalid') return { tone: 'err', label: tr('Invalid'), note: p.problem ?? tr('The manifest could not be read.') }
  if (!p.enabled) return { tone: 'off', label: tr('Off') }
  const skipped = res?.skipped?.find((s) => s.name === p.name)
  if (res?.loaded && !res.loaded.includes(p.name)) return { tone: 'off', label: tr('Off here'), note: skipped?.reason ?? tr('Turned off for this workspace (enabledPlugins in .ode/settings.json).') }
  if (p.missingEnv.length) return { tone: 'warn', label: tr('Needs setup'), note: p.missingEnv.length === 1 ? tr('Set {vars} before starting the app. Parts that need it may fail.', { vars: p.missingEnv.join(', ') }) : tr('Set {vars} before starting the app. Parts that need them may fail.', { vars: p.missingEnv.join(', ') }) }
  if (p.hooks === 'changed') return { tone: 'warn', label: tr('Hooks paused'), note: tr('The plugin changed since you trusted its hooks, so they are paused. Review them in Hooks below.') }
  return { tone: 'ok', label: tr('On') }
}

function pluginFacts(p: PluginSummary) {
  const f: string[] = []
  const skills = p.skillInfo?.length ?? p.skills.length
  if (skills) f.push(plural(skills, 'skill'))
  if (p.commands.length) f.push(plural(p.commands.length, 'command'))
  if (p.agents.length) f.push(plural(p.agents.length, 'agent'))
  if (p.mcpServers.length) f.push(plural(p.mcpServers.length, 'MCP server'))
  const hooks = p.hookCommands?.length ?? 0
  if (hooks) f.push(`${plural(hooks, 'hook')}${p.hooks === 'trusted' ? '' : ` · ${tr('off')}`}`)
  return f
}

/** Where a non-plugin skill lives: project (.agent/.claude in the workspace) or user (~). */
export function skillOrigin(s: SkillSummary, cwd?: string, home?: string) {
  if (s.plugin) return tr('Plugin · {name}', { name: s.plugin })
  const r = s.root ?? s.path
  if (cwd && (r === cwd || r.startsWith(cwd + '/'))) return tr('Project')
  if (home && r.startsWith(home + '/')) return tr('User')
  return tr('Other')
}

export const ROLE_ORIGIN: Record<RoleSummary['source'], string> = { builtin: 'Built-in', user: 'User', project: 'Project', plugin: 'Plugin' }

export interface CatalogInput {
  plugins?: PluginsResponse
  skills?: SkillSummary[]
  mcp?: McpResponse
  roles?: RoleSummary[]
  cwd?: string
  home?: string
  /** skills the current session loaded */
  used?: Set<string>
}

/** Every extension as a card, in a stable order: plugins, then skills, MCP servers and agents. */
export function buildCatalog(o: CatalogInput): ExtItem[] {
  const out: ExtItem[] = []
  for (const p of o.plugins?.installed ?? []) {
    const st = pluginState(p, o.plugins)
    out.push({ id: `plugin:${p.name}`, kind: 'plugin', name: p.name, title: displayName(p.name), description: p.description, origin: p.version ? `v${p.version}` : tr('Plugin'), tone: st.tone, status: st.label, facts: pluginFacts(p), keywords: p.keywords ?? [] })
  }
  for (const s of o.skills ?? []) {
    const used = o.used?.has(s.name)
    out.push({ id: `skill:${s.name}`, kind: 'skill', name: s.name, title: s.plugin ? s.name.slice(s.plugin.length + 1) : s.name, description: s.description, origin: skillOrigin(s, o.cwd, o.home), ...(s.plugin ? { plugin: s.plugin } : {}), tone: 'ok', status: used ? tr('Loaded') : tr('Ready'), facts: [], keywords: [] })
  }
  const pluginServers = new Map((o.plugins?.installed ?? []).flatMap((p) => p.mcpServers.map((m) => [m, p.name] as const)))
  for (const m of o.mcp?.servers ?? []) {
    const tone: ExtTone = m.status === 'connected' ? 'ok' : m.status === 'failed' ? 'err' : m.status === 'disabled' ? 'off' : 'busy'
    const plugin = pluginServers.get(m.name)
    out.push({ id: `mcp:${m.name}`, kind: 'mcp', name: m.name, title: plugin ? m.name.slice(plugin.length + 1) : m.name, description: m.server ? `${m.server.name}${m.server.version ? ` v${m.server.version}` : ''} · ${m.transport ?? 'stdio'}` : (m.error?.split('\n')[0] ?? m.target), origin: plugin ? tr('Plugin · {name}', { name: plugin }) : tr('Workspace'), ...(plugin ? { plugin } : {}), tone, status: tr(m.status === 'connected' ? 'Connected' : m.status === 'failed' ? 'Failed' : m.status === 'disabled' ? 'Disabled' : 'Connecting'), facts: m.tools.length ? [plural(m.tools.length, 'tool')] : [], keywords: m.tools.map((t) => t.tool) })
  }
  for (const r of o.roles ?? []) {
    out.push({ id: `agent:${r.name}`, kind: 'agent', name: r.name, title: r.plugin ? r.name.slice(r.plugin.length + 1) || r.name : r.name, description: r.description, origin: r.plugin ? tr('Plugin · {name}', { name: r.plugin }) : tr(ROLE_ORIGIN[r.source]), ...(r.plugin ? { plugin: r.plugin } : {}), tone: 'ok', status: r.model ?? '', facts: [r.tools.length ? plural(r.tools.length, 'tool') : tr('read-only')], keywords: r.tools })
  }
  return out
}

/** Case-insensitive match over name, title, description, origin and keywords; best matches first (name prefix, name, rest). */
export function filterCatalog(items: ExtItem[], cat: ExtCategory, q: string): ExtItem[] {
  const kind = CATEGORIES.find((c) => c.id === cat)?.kind
  const pool = kind ? items.filter((i) => i.kind === kind) : items
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return pool
  const scored: Array<[ExtItem, number, number]> = []
  pool.forEach((i, idx) => {
    const name = `${i.name} ${i.title}`.toLowerCase()
    const hay = `${name} ${i.description} ${i.origin} ${i.keywords.join(' ')} ${i.plugin ?? ''}`.toLowerCase()
    if (!terms.every((t) => hay.includes(t))) return
    const t0 = terms[0]!
    const score = i.name.toLowerCase().startsWith(t0) || i.title.toLowerCase().startsWith(t0) ? 0 : name.includes(t0) ? 1 : 2
    scored.push([i, score, idx])
  })
  return scored.sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([i]) => i)
}

export function countByCategory(items: ExtItem[]): Record<ExtCategory, number> {
  const c: Record<ExtCategory, number> = { all: items.length, plugins: 0, skills: 0, mcp: 0, agents: 0 }
  for (const i of items) c[i.kind === 'plugin' ? 'plugins' : i.kind === 'skill' ? 'skills' : i.kind === 'mcp' ? 'mcp' : 'agents']++
  return c
}

/** Items needing attention (failed MCP, modified plugin, missing env), shown in the overview strip. */
export const attentionItems = (items: ExtItem[]) => items.filter((i) => i.tone === 'err' || i.tone === 'warn')

/** CLI commands that stay useful next to the page's own buttons (scripting, CI). */
export function cliHints(p: Pick<PluginSummary, 'name' | 'source'> & Partial<Pick<PluginSummary, 'hooks'>>) {
  const hints = [`agent plugin verify`, `agent plugin update ${p.name}`]
  if (p.hooks === 'untrusted' || p.hooks === 'changed') hints.push(`agent plugin trust ${p.name}`)
  else if (p.hooks === 'trusted') hints.push(`agent plugin untrust ${p.name}`)
  return hints
}
export const INSTALL_HINT = 'agent plugin install <path | git-url#ref>'

// ---- BL-080b: install / update / remove from the page ----

const GIT_RE = /^(https?|ssh|git|file):\/\//
/** Same rule as the server: a git URL, or an absolute / ~ folder. */
export const isGitInput = (s: string) => GIT_RE.test(s) || /^[\w.-]+@[\w.-]+:/.test(s) || /\.git(#.*)?$/.test(s)

export interface SourceInput {
  kind: 'git' | 'path' | 'empty' | 'invalid'
  /** what is sent as `source` (a git URL keeps its #ref, which the server splits) */
  source: string
  ref?: string
  error?: string
  /** short label for the kind chip next to the input */
  label: string
}

/** Classify what the user typed in the Add plugin field (git URL with optional #ref, or a folder). */
export function parseSourceInput(text: string, refText = ''): SourceInput {
  const t = text.trim()
  const extraRef = refText.trim()
  if (!t) return { kind: 'empty', source: '', label: '' }
  if (isGitInput(t)) {
    const hash = t.lastIndexOf('#')
    const url = hash > 0 ? t.slice(0, hash) : t
    const ref = extraRef || (hash > 0 ? t.slice(hash + 1) : '')
    if (ref && (ref.startsWith('-') || /[\s~^:?*[\\]/.test(ref))) return { kind: 'invalid', source: t, error: tr('“{ref}” is not a valid branch, tag or commit.', { ref }), label: 'Git' }
    return { kind: 'git', source: url, ...(ref ? { ref } : {}), label: ref ? `Git · ${ref.length > 12 && /^[0-9a-f]+$/.test(ref) ? ref.slice(0, 12) : ref}` : tr('Git · default branch') }
  }
  if (t.startsWith('/') || t === '~' || t.startsWith('~/')) {
    return { kind: 'path', source: t, label: tr('Folder') }
  }
  return { kind: 'invalid', source: t, error: tr('Use an absolute folder path (or ~/…) or a git URL.'), label: '' }
}

export type StepState = 'pending' | 'active' | 'done' | 'failed'
export interface StepRow {
  step: PluginOpStep
  label: string
  state: StepState
  message: string
}
export const STEP_LABEL: Record<PluginOpStep, string> = { fetch: 'Fetch source', checkout: 'Pin commit', read: 'Read manifest', copy: 'Copy files', verify: 'Verify digest', save: 'Install' }

/** Progress lines the plugin installer reports (core text), in the interface language; unknown lines pass through. */
export function stepMessage(msg: string): string {
  let m: RegExpExecArray | null
  if (msg === 'Reading the manifest') return tr('Reading the manifest')
  if (msg === 'Using the default branch') return tr('Using the default branch')
  if ((m = /^Cloning (.+)$/.exec(msg))) return tr('Cloning {source}', { source: m[1] })
  if ((m = /^Checking out (.+)$/.exec(msg))) return tr('Checking out {ref}', { ref: m[1] })
  if ((m = /^Reading (.+)$/.exec(msg))) return tr('Reading {source}', { source: m[1] })
  if ((m = /^Copying (.+)$/.exec(msg))) return tr('Copying {name}', { name: m[1] })
  if ((m = /^(\d+) files?; computing the digest$/.exec(msg))) return tn(Number(m[1]), '{n} file; computing the digest', '{n} files; computing the digest')
  if ((m = /^Replacing (.+)$/.exec(msg))) return tr('Replacing {name}', { name: m[1] })
  if ((m = /^Installing (.+)$/.exec(msg))) return tr('Installing {name}', { name: m[1] })
  return msg
}

/** One row per planned step: reported steps are done (the latest is active while running, failed if the op failed). */
export function opSteps(op: Pick<PluginOp, 'plan' | 'steps' | 'status'>): StepRow[] {
  const seen = new Map(op.steps.map((s) => [s.step, s]))
  const last = op.steps.at(-1)?.step
  return op.plan.map((step) => {
    const s = seen.get(step)
    let state: StepState = 'pending'
    if (s) state = step === last ? (op.status === 'running' ? 'active' : op.status === 'failed' ? 'failed' : 'done') : 'done'
    else if (op.status === 'running' && !last && step === op.plan[0]) state = 'active'
    return { step, label: STEP_LABEL[step] ? tr(STEP_LABEL[step]) : (s?.label ?? step), state, message: s?.message ? stepMessage(s.message) : '' }
  })
}

/** 0..1 for the progress bar. */
export function opProgress(op: Pick<PluginOp, 'plan' | 'steps' | 'status'>) {
  if (op.status === 'done') return 1
  if (!op.plan.length) return 0
  const done = opSteps(op).filter((r) => r.state === 'done').length
  return Math.min(1, (done + (op.status === 'running' ? 0.5 : 0)) / op.plan.length)
}

/** Fact chips for the preview card. */
export function previewFacts(pv: Pick<PluginPreviewResponse, 'skills' | 'commands' | 'agents' | 'mcpServers' | 'hookCommands' | 'files'>) {
  const f: string[] = []
  if (pv.skills.length) f.push(plural(pv.skills.length, 'skill'))
  if (pv.commands.length) f.push(plural(pv.commands.length, 'command'))
  if (pv.agents.length) f.push(plural(pv.agents.length, 'agent'))
  if (pv.mcpServers.length) f.push(plural(pv.mcpServers.length, 'MCP server'))
  if (pv.hookCommands.length) f.push(plural(pv.hookCommands.length, 'hook'))
  f.push(plural(pv.files, 'file'))
  return f
}

/** What installing this preview would do to an existing copy; `needsForce` means Install must replace it. */
export function previewNotice(pv: Pick<PluginPreviewResponse, 'name' | 'version' | 'installed'>): { tone: 'ok' | 'warn' | 'info'; text: string; needsForce: boolean } | undefined {
  const i = pv.installed
  if (!i) return undefined
  if (i.sameDigest) return { tone: 'ok', text: tr('{name} is already installed with exactly these files.', { name: pv.name }), needsForce: true }
  const from = i.version ? `v${i.version}` : tr('the installed copy')
  const to = pv.version ? `v${pv.version}` : tr('this version')
  return { tone: 'warn', text: tr('{name} is installed ({from}). Installing replaces it with {to}; its on/off switches are kept.', { name: pv.name, from, to }), needsForce: true }
}

/** Result line after an install / update finishes. */
export function opSummary(op: Pick<PluginOp, 'kind' | 'status' | 'name' | 'error' | 'replaced' | 'previous' | 'plugin'>) {
  if (op.status === 'failed') return op.error ? pluginError(op.error) : tr('Failed')
  if (op.status === 'running') return op.kind === 'install' ? tr('Installing…') : tr('Updating…')
  const name = op.plugin?.name ?? op.name ?? tr('Plugin')
  const v = op.plugin?.version ? ` v${op.plugin.version}` : ''
  if (op.kind === 'update') {
    const prev = op.previous?.commit && op.plugin?.commit === op.previous.commit && op.previous.version === op.plugin?.version
    if (prev) return tr('{name} is up to date.', { name })
    const to = v ? v.trim() : ''
    if (op.previous?.version && op.previous.version !== op.plugin?.version) return to ? tr('{name} updated from v{from} to {to}.', { name, from: op.previous.version, to }) : tr('{name} updated from v{from} to the latest source.', { name, from: op.previous.version })
    return to ? tr('{name} updated to {to}.', { name, to }) : tr('{name} updated to the latest source.', { name })
  }
  return op.replaced ? tr('{name} replaced. New turns can use it.', { name: name + v }) : tr('{name} installed. New turns can use it.', { name: name + v })
}

/** Skills an update added / removed (for the toast). */
export function skillDiff(before: string[], after: string[]) {
  const b = new Set(before)
  const a = new Set(after)
  return { added: after.filter((s) => !b.has(s)), removed: before.filter((s) => !a.has(s)) }
}

/** Short source for display: "~/…" under home, git URLs without the scheme. */
export function shortSource(src: string, home?: string) {
  if (home && src.startsWith(home + '/')) return '~' + src.slice(home.length)
  return src.replace(/^https?:\/\//, '')
}

/** Optimistic skill toggle for the detail page (the server answer replaces it). */
export function withSkillToggled(p: PluginSummary, skill: string, enabled: boolean): PluginSummary {
  const disabled = new Set(p.disabledSkills)
  if (enabled) disabled.delete(skill)
  else disabled.add(skill)
  return {
    ...p,
    disabledSkills: [...disabled].sort(),
    skillInfo: p.skillInfo.map((s) => (s.name === skill ? { ...s, enabled } : s)),
    skills: enabled ? [...new Set([...p.skills, `${p.name}:${skill}`])].sort() : p.skills.filter((s) => s !== `${p.name}:${skill}`),
  }
}

/** What a toggle changes, for the toast under the header. */
export function toggleNote(p: Pick<PluginSummary, 'name' | 'mcpServers'>, enabled: boolean, skill?: string) {
  const what = skill ? `${p.name}:${skill}` : p.name
  const head = enabled ? tr('{name} turned on. New turns pick it up.', { name: what }) : tr('{name} turned off. New turns pick it up.', { name: what })
  return !skill && p.mcpServers.length ? `${head} ${tr('Its MCP servers change after the app restarts.')}` : head
}
