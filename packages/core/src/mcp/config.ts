import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settingsFiles } from '../settings'
import { readSettingsText } from '../settings-text'

/** One entry of `mcpServers` (same shape as Claude Code's .mcp.json). */
export interface McpServerConfig {
  /** default: "stdio" when `command` is set, "http" when `url` is set */
  type?: 'stdio' | 'http' | 'streamable-http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** working directory for stdio servers (default: the session cwd) */
  cwd?: string
  url?: string
  headers?: Record<string, string>
  disabled?: boolean
  /** per-call timeout in ms (default 60 s; small values <= 300 are read as seconds); progress from the server restarts it */
  timeout?: number
}

export type McpTransportKind = 'stdio' | 'http' | 'sse'

export function transportKind(c: McpServerConfig): McpTransportKind | undefined {
  if (c.type === 'sse') return 'sse'
  if (c.type === 'http' || c.type === 'streamable-http') return 'http'
  if (c.type === 'stdio') return 'stdio'
  if (c.command) return 'stdio'
  if (c.url) return 'http'
  return undefined
}

const BLOCKED_MCP_ENV = new Set(['ODE_AGENT_TOKEN'])

/** Strip internal host tokens that must never be interpolated into MCP server configs. */
export function withoutBlockedMcpEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!('ODE_AGENT_TOKEN' in env)) return env
  const next = { ...env }
  for (const k of BLOCKED_MCP_ENV) delete next[k]
  return next
}

/** Expand `${VAR}` and `${VAR:-default}` (Claude Code compatible) so secrets can stay in env vars. */
export function expandEnv(s: string, env: NodeJS.ProcessEnv): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, def?: string) => (BLOCKED_MCP_ENV.has(name) ? (def ?? '') : (env[name] ?? def ?? '')))
}

/**
 * Load merged MCP server configs while tracking which entries came strictly from global `~/.ode/settings.json`
 * without being overridden by repo-scoped `.mcp.json` / `.ode/settings*.json` or plugins.
 */
export function loadScopedMcpServers(
  cwd: string,
  home = os.homedir(),
  untrustedBase: Record<string, McpServerConfig> = {},
): { servers: Record<string, McpServerConfig>; trustedServers: Set<string> } {
  const servers: Record<string, McpServerConfig> = { ...untrustedBase }
  const trustedServers = new Set<string>()
  const globalFile = path.resolve(home, '.ode', 'settings.json')
  for (const f of settingsFiles(cwd, home)) {
    if (!fs.existsSync(f)) continue
    let s: { mcpServers?: Record<string, McpServerConfig> }
    try {
      s = JSON.parse(readSettingsText(f)) as { mcpServers?: Record<string, McpServerConfig> }
    } catch (e: any) {
      throw new Error(`Invalid JSON in ${f}: ${e.message}`)
    }
    const isGlobal = path.resolve(f) === globalFile
    for (const [name, cfg] of Object.entries(s.mcpServers ?? {})) {
      servers[name] = cfg
      if (isGlobal) trustedServers.add(name)
      else trustedServers.delete(name)
    }
  }
  return { servers, trustedServers }
}

export function expandConfig(c: McpServerConfig, env: NodeJS.ProcessEnv): McpServerConfig {
  const map = (o?: Record<string, string>) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, expandEnv(String(v), env)])) : undefined)
  return {
    ...c,
    command: c.command && expandEnv(c.command, env),
    args: c.args?.map((a) => expandEnv(String(a), env)),
    env: map(c.env),
    cwd: c.cwd && expandEnv(c.cwd, env),
    url: c.url && expandEnv(c.url, env),
    headers: map(c.headers),
  }
}

/** Tool names must match ^[a-zA-Z0-9_-]{1,64}$ for most model APIs; append a short hash when truncated so long names never collide. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_')
  const full = `mcp__${clean(server)}__${clean(tool)}`
  if (full.length <= 64) return full
  const hash = createHash('sha256').update(`${server}\0${tool}`).digest('hex').slice(0, 8)
  return `${full.slice(0, 55)}_${hash}`
}
