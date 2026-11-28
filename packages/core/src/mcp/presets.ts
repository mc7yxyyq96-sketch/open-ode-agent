import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { McpServerConfig } from './config'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/**
 * BL-098 slice 2: optional built-in MCP servers the user can switch on with one click. A preset is just an
 * `mcpServers` entry written to the user's ~/.ode/settings.json (so it shows up, and can be edited, like any
 * other server). Nothing is downloaded until a session starts the server (npx / uvx fetch the pinned version).
 * BL-383: the presets are a small curated catalog (well-known servers, every version pinned) grouped by
 * category; `uvx` (Python) servers start through `uvx pkg==version`.
 * BL-383b: keyed presets (GitHub / Brave …) keep the key in the vault or an env var — settings.json only
 * ever stores `${ENV}` placeholders; remote HTTP presets use `runner: 'http'` + `url` / `headers`.
 * BL-383c: multi-secret presets (`secrets: McpPresetSecret[]`, e.g. Slack bot token + team id); per-workspace
 * on/off and health history live in workspace-off.ts / health-history.ts.
 */
export type McpPresetCategory = 'browser' | 'docs' | 'web' | 'memory' | 'thinking' | 'dev' | 'time'
export const MCP_PRESET_CATEGORIES: McpPresetCategory[] = ['browser', 'docs', 'web', 'memory', 'thinking', 'dev', 'time']
export type McpPresetRunner = 'npx' | 'uvx' | 'http'

/** BL-383b/c: a catalog server secret. The value never lands in settings.json. */
export interface McpPresetSecret {
  /** env var name written into the config as `${NAME}` and expected by the server */
  env: string
  /** other env names that also satisfy the need (copied into `env` when starting) */
  envAlts?: string[]
  /** desktop key-vault id (reuse connector ids like `cx_github` / `cx_web`) */
  vaultId: string
  /** short label for the write-only key field */
  label: string
}

export interface McpPreset {
  id: string
  /** the mcpServers key it is saved under */
  server: string
  name: string
  description: string
  package: string
  version: string
  license: string
  homepage: string
  /** optional switches the UI offers */
  options: Array<{ id: string; label: string; flag: string; default: boolean }>
  category: McpPresetCategory
  /** how it starts: `npx` / `uvx` (stdio) or remote `http` */
  runner: McpPresetRunner
  /** what it can touch, in a few words (shown on the card so nobody adds a server blind) */
  access: string
  /** a data file the server keeps under ~/.ode/mcp/ (passed in `env` as this variable) */
  dataFile?: { env: string; name: string }
  /** BL-383b: remote HTTP MCP (only when runner is `http`) */
  url?: string
  headers?: Record<string, string>
  /** BL-383b: needs a key (vault or env); settings only store `${env}` (single-secret shorthand) */
  secret?: McpPresetSecret
  /** BL-383c: several keys (e.g. Slack bot token + team id); wins over `secret` when set */
  secrets?: McpPresetSecret[]
}

export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'playwright',
    server: 'playwright',
    name: 'Playwright browser',
    description: 'Microsoft’s Playwright MCP server: the agent drives its own Chromium (open pages, click, type, fill forms, screenshots). Sensitive actions still ask.',
    package: '@playwright/mcp',
    version: '0.0.83',
    license: 'Apache-2.0',
    homepage: 'https://github.com/microsoft/playwright-mcp',
    options: [
      { id: 'isolated', label: 'Fresh browser profile each time (no saved logins)', flag: '--isolated', default: true },
      { id: 'headless', label: 'Hide the browser window (headless)', flag: '--headless', default: false },
    ],
    category: 'browser',
    runner: 'npx',
    access: 'Opens and controls its own browser',
  },
  {
    id: 'chrome-devtools',
    server: 'chrome-devtools',
    name: 'Chrome DevTools',
    description: 'Google’s Chrome DevTools MCP server: performance traces, network requests, console messages and screenshots of a page in its own Chrome, for debugging web apps.',
    package: 'chrome-devtools-mcp',
    version: '1.12.0',
    license: 'Apache-2.0',
    homepage: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    options: [
      { id: 'isolated', label: 'Fresh browser profile each time (no saved logins)', flag: '--isolated', default: true },
      { id: 'headless', label: 'Hide the browser window (headless)', flag: '--headless', default: false },
    ],
    category: 'browser',
    runner: 'npx',
    access: 'Opens and controls its own Chrome',
  },
  {
    id: 'context7',
    server: 'context7',
    name: 'Context7 docs',
    description: 'Up-to-date documentation and code examples for thousands of libraries, fetched by name and version, so answers don’t rely on old training data. Works without a key (rate-limited).',
    package: '@upstash/context7-mcp',
    version: '4.5.0',
    license: 'MIT',
    homepage: 'https://github.com/upstash/context7',
    options: [],
    category: 'docs',
    runner: 'npx',
    access: 'Sends library names and questions to context7.com',
  },
  {
    id: 'fetch',
    server: 'fetch',
    name: 'Fetch',
    description: 'Reference MCP server that downloads a web page and turns it into Markdown, in chunks for long pages.',
    package: 'mcp-server-fetch',
    version: '2026.11.4',
    license: 'MIT',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    options: [],
    category: 'web',
    runner: 'uvx',
    access: 'Reads web pages',
  },
  {
    id: 'memory',
    server: 'memory',
    name: 'Knowledge graph memory',
    description: 'Reference MCP server that keeps people, projects and facts as a small knowledge graph the agent can add to and search. Saved in ~/.ode/mcp/memory.jsonl.',
    package: '@modelcontextprotocol/server-memory',
    version: '2.1.0',
    license: 'MIT / Apache-2.0',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    options: [],
    category: 'memory',
    runner: 'npx',
    access: 'Writes one local file',
    dataFile: { env: 'MEMORY_FILE_PATH', name: 'memory.jsonl' },
  },
  {
    id: 'sequential-thinking',
    server: 'sequential-thinking',
    name: 'Sequential thinking',
    description: 'Reference MCP server for step-by-step problem solving: the model writes, revises and branches numbered thoughts before it answers.',
    package: '@modelcontextprotocol/server-sequential-thinking',
    version: '2.1.1',
    license: 'MIT / Apache-2.0',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking',
    options: [],
    category: 'thinking',
    runner: 'npx',
    access: 'Nothing outside the chat',
  },
  {
    id: 'git',
    server: 'git',
    name: 'Git',
    description: 'Reference MCP server for git: status, diff, log, show, branches and commits in a repository the agent names.',
    package: 'mcp-server-git',
    version: '2026.11.4',
    license: 'MIT',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
    options: [],
    category: 'dev',
    runner: 'uvx',
    access: 'Reads and commits in git repositories',
  },
  {
    id: 'time',
    server: 'time',
    name: 'Clock & time zones',
    description: 'Reference MCP server for the current time in any time zone and conversions between zones.',
    package: 'mcp-server-time',
    version: '2026.11.4',
    license: 'MIT',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time',
    options: [],
    category: 'time',
    runner: 'uvx',
    access: 'Nothing outside the chat',
  },
  {
    id: 'github',
    server: 'github',
    name: 'GitHub',
    description: 'Official GitHub remote MCP: issues, PRs, repos and code search over HTTPS. Needs a personal access token (same key as the GitHub connector). The token stays in the vault — settings only store ${GITHUB_TOKEN}.',
    package: 'github/github-mcp-server',
    version: '1.0.0',
    license: 'MIT',
    homepage: 'https://github.com/github/github-mcp-server',
    options: [],
    category: 'dev',
    runner: 'http',
    access: 'Talks to api.github.com as you',
    url: 'https://api.githubcopilot.com/mcp/',
    headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
    secret: {
      env: 'GITHUB_TOKEN',
      envAlts: ['GH_TOKEN'],
      vaultId: 'cx_github',
      label: 'GitHub personal access token',
    },
  },
  {
    id: 'brave-search',
    server: 'brave-search',
    name: 'Brave Search',
    description: 'Reference MCP server for Brave Search (web and local). Needs a Brave Search API key (same key as the Web connector when the engine is Brave). The key stays in the vault — settings only store ${BRAVE_API_KEY}.',
    package: '@modelcontextprotocol/server-brave-search',
    version: '0.6.2',
    license: 'MIT',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/brave-search',
    options: [],
    category: 'web',
    runner: 'npx',
    access: 'Sends search queries to Brave',
    secret: {
      env: 'BRAVE_API_KEY',
      envAlts: ['BRAVE_SEARCH_API_KEY', 'ODE_WEB_SEARCH_KEY'],
      vaultId: 'cx_web',
      label: 'Brave Search API key',
    },
  },
  {
    id: 'slack',
    server: 'slack',
    name: 'Slack',
    description: 'Reference MCP server for Slack: channels, messages, reactions and user profiles. Needs a bot token (xoxb-…) and team id (T…). Both stay in the vault — settings only store ${SLACK_BOT_TOKEN} and ${SLACK_TEAM_ID}.',
    package: '@modelcontextprotocol/server-slack',
    version: '2025.4.25',
    license: 'MIT',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/2025.4.25/src/slack',
    options: [],
    category: 'web',
    runner: 'npx',
    access: 'Talks to Slack as your bot',
    secrets: [
      { env: 'SLACK_BOT_TOKEN', vaultId: 'cx_slack_bot', label: 'Slack bot token (xoxb-…)' },
      { env: 'SLACK_TEAM_ID', vaultId: 'cx_slack_team', label: 'Slack team ID (T…)' },
    ],
  },
]

export const mcpPreset = (id: string) => MCP_PRESETS.find((p) => p.id === id)

/** BL-383c: secrets this preset needs (`secrets` wins over the single `secret` shorthand) */
export function presetSecrets(p: McpPreset): McpPresetSecret[] {
  if (p.secrets?.length) return p.secrets
  return p.secret ? [p.secret] : []
}

/** where a preset with a `dataFile` keeps it */
export const presetDataPath = (p: McpPreset, home: string) => (p.dataFile ? path.join(home, '.ode', 'mcp', p.dataFile.name) : undefined)

/** BL-383b: lookup that never returns the value to callers outside the server (boolean / env merge only). */
export type McpSecretLookup = (vaultId: string) => string | undefined

/** does env or the vault already have every key this preset needs? */
export function hasMcpSecret(p: McpPreset, secrets: McpSecretLookup | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const need = presetSecrets(p)
  if (!need.length) return true
  return need.every((s) => {
    if (env[s.env]?.trim()) return true
    for (const alt of s.envAlts ?? []) if (env[alt]?.trim()) return true
    return !!secrets?.(s.vaultId)?.trim()
  })
}

/**
 * BL-383b: map vault / alt env names into the `${ENV}` names keyed presets expand.
 * Returns only the missing names (process env wins). Never logs values.
 */
export function mcpSecretEnv(secrets: McpSecretLookup | undefined, env: NodeJS.ProcessEnv = process.env, presets: McpPreset[] = MCP_PRESETS): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of presets) {
    for (const s of presetSecrets(p)) {
      if (env[s.env]?.trim() || out[s.env]) continue
      let v: string | undefined
      for (const alt of s.envAlts ?? []) {
        const a = env[alt]?.trim()
        if (a) {
          v = a
          break
        }
      }
      if (!v) v = secrets?.(s.vaultId)?.trim()
      if (v) out[s.env] = v
    }
  }
  return out
}

/** env vars a keyed preset writes as `${NAME}` placeholders (never the value) */
function secretPlaceholders(p: McpPreset): Record<string, string> | undefined {
  const need = presetSecrets(p)
  if (!need.length) return undefined
  return Object.fromEntries(need.map((s) => [s.env, `\${${s.env}}`]))
}

/** the mcpServers entry for a preset with the chosen options (`home` places a preset's data file) */
export function presetConfig(p: McpPreset, options: Record<string, boolean> = {}, home?: string): McpServerConfig {
  if (p.runner === 'http') {
    if (!p.url) throw new Error(`http preset "${p.id}" needs a url`)
    return { type: 'http', url: p.url, ...(p.headers ? { headers: { ...p.headers } } : {}) }
  }
  const flags = p.options.filter((o) => options[o.id] ?? o.default).map((o) => o.flag)
  const dataEnv = home && p.dataFile ? { [p.dataFile.env]: presetDataPath(p, home)! } : undefined
  const secretEnv = secretPlaceholders(p)
  const env = dataEnv || secretEnv ? { ...dataEnv, ...secretEnv } : undefined
  if (p.runner === 'uvx') return { command: 'uvx', args: [`${p.package}==${p.version}`, ...flags], ...(env ? { env } : {}) }
  return { command: 'npx', args: ['-y', `${p.package}@${p.version}`, ...flags], ...(env ? { env } : {}) }
}

/** does a saved entry still look like this preset (same runner / package / url)? */
export function isPresetEntry(p: McpPreset, entry: McpServerConfig | undefined): boolean {
  if (!entry) return false
  if (p.runner === 'http') {
    if (!p.url || !entry.url) return false
    const a = entry.url.replace(/\/$/, '')
    const b = p.url.replace(/\/$/, '')
    return a === b
  }
  if (entry.command !== p.runner) return false
  const args = Array.isArray(entry.args) ? entry.args.map(String) : []
  return args.some((a) => a === p.package || a.startsWith(`${p.package}@`) || a.startsWith(`${p.package}==`))
}

export interface McpPresetState {
  id: string
  enabled: boolean
  /** the saved entry no longer looks like ours (edited by hand: other command or package) */
  custom: boolean
  options: Record<string, boolean>
}

const settingsFile = (home: string) => path.join(home, '.ode', 'settings.json')

function readObject(file: string): Record<string, any> {
  if (!fs.existsSync(file)) return {}
  const parsed = JSON.parse(readSettingsText(file))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed
}

export function presetState(p: McpPreset, home = os.homedir()): McpPresetState {
  let entry: McpServerConfig | undefined
  try {
    entry = readObject(settingsFile(home)).mcpServers?.[p.server]
  } catch {
    entry = undefined
  }
  const args = Array.isArray(entry?.args) ? entry!.args.map(String) : []
  const ours = isPresetEntry(p, entry)
  const options = Object.fromEntries(p.options.map((o) => [o.id, entry && ours ? args.includes(o.flag) : o.default]))
  return { id: p.id, enabled: !!entry && !entry.disabled, custom: !!entry && !ours, options }
}

/**
 * Switch a preset on (writes/updates its entry with the options) or off (removes our entry; a hand-edited
 * entry is only marked `disabled` so the user's edits survive). Other settings are kept.
 */
export function setPresetEnabled(home: string, id: string, enabled: boolean, options: Record<string, boolean> = {}): McpPresetState {
  const p = mcpPreset(id)
  if (!p) throw new Error(`unknown preset "${id}"`)
  const before = presetState(p, home)
  const file = settingsFile(home)
  const obj = readObject(file)
  const servers = obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers) ? obj.mcpServers : {}
  if (enabled) {
    if (before.custom) {
      // keep the user's own entry, just make sure it runs
      delete servers[p.server].disabled
    } else servers[p.server] = presetConfig(p, { ...before.options, ...options }, home)
  } else if (servers[p.server]) {
    if (before.custom) servers[p.server].disabled = true
    else delete servers[p.server]
  }
  if (Object.keys(servers).length) obj.mcpServers = servers
  else delete obj.mcpServers
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, obj)
  return presetState(p, home)
}

/** BL-383: the entry a check should start: the saved one (hand edits included) when there is one, else the preset's */
export function presetEntry(p: McpPreset, home: string): McpServerConfig {
  try {
    const saved = readObject(settingsFile(home)).mcpServers?.[p.server]
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return { ...saved, disabled: false }
  } catch {
    /* unreadable settings: fall back to the preset */
  }
  return presetConfig(p, {}, home)
}

