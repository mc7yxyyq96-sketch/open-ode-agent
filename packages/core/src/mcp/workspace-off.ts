/**
 * BL-383c: per-workspace MCP catalog on/off. Global ~/.ode/settings.json (and the catalog) stay the
 * source of truth for server config; a project may hide servers for this folder only via `mcp.off` in
 * `.ode/settings.local.json` (same off-list shape as OpenBot's per-bot mcp.off). Empty = all on.
 * Session tool lists respect the off-list because mcpFor marks those servers disabled before start.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { McpServerConfig } from './config'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export class WorkspaceMcpOffError extends Error {}

const NAME_RE = /^[a-z0-9][a-z0-9:_-]{0,80}$/i
const localFile = (cwd: string) => path.join(cwd, '.ode', 'settings.local.json')

/** clean an off list; bad names and non-arrays refuse */
export function cleanWorkspaceMcpOffList(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new WorkspaceMcpOffError('off must be a list of MCP server names')
  const out: string[] = []
  for (const x of raw) {
    if (typeof x !== 'string') throw new WorkspaceMcpOffError('each off entry must be an MCP server name')
    const n = x.trim()
    if (!n) continue
    if (!NAME_RE.test(n)) throw new WorkspaceMcpOffError(`bad MCP server name "${n}"`)
    if (!out.includes(n)) out.push(n)
  }
  return out.sort()
}

function readLocal(cwd: string): Record<string, unknown> {
  const f = localFile(cwd)
  if (!fs.existsSync(f)) return {}
  try {
    const parsed = JSON.parse(readSettingsText(f))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed as Record<string, unknown>
  } catch (e: any) {
    throw new WorkspaceMcpOffError(`Invalid JSON in ${f}: ${e.message}`)
  }
}

function writeLocal(cwd: string, obj: Record<string, unknown>) {
  const f = localFile(cwd)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  writeSettingsJson(f, obj)
}

/** names switched off for this project folder */
export function readWorkspaceMcpOff(cwd: string): string[] {
  try {
    const mcp = readLocal(cwd).mcp
    if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) return []
    return cleanWorkspaceMcpOffList((mcp as { off?: unknown }).off)
  } catch (e) {
    if (e instanceof WorkspaceMcpOffError && /Invalid JSON/.test(e.message)) throw e
    return []
  }
}

/** replace the whole off list (empty clears); returns the stored list */
export function setWorkspaceMcpOff(cwd: string, raw: unknown): string[] {
  const off = cleanWorkspaceMcpOffList(raw)
  const obj = readLocal(cwd)
  if (off.length) obj.mcp = { ...(typeof obj.mcp === 'object' && obj.mcp && !Array.isArray(obj.mcp) ? obj.mcp : {}), off }
  else if (obj.mcp && typeof obj.mcp === 'object' && !Array.isArray(obj.mcp)) {
    const rest = { ...(obj.mcp as Record<string, unknown>) }
    delete rest.off
    if (Object.keys(rest).length) obj.mcp = rest
    else delete obj.mcp
  }
  if (Object.keys(obj).length) writeLocal(cwd, obj)
  else {
    const f = localFile(cwd)
    if (fs.existsSync(f)) fs.writeFileSync(f, '{}\n')
  }
  return off
}

/** flip one server for this folder; returns the new off list */
export function setWorkspaceMcpServerOff(cwd: string, server: string, off: boolean): string[] {
  const name = cleanWorkspaceMcpOffList([server])[0]
  if (!name) throw new WorkspaceMcpOffError('server name required')
  const cur = new Set(readWorkspaceMcpOff(cwd))
  if (off) cur.add(name)
  else cur.delete(name)
  return setWorkspaceMcpOff(cwd, [...cur])
}

/** mark off-list servers disabled without dropping their config (global entry stays) */
export function applyWorkspaceMcpOff(
  servers: Record<string, McpServerConfig>,
  off: readonly string[],
): Record<string, McpServerConfig> {
  if (!off.length) return servers
  const hide = new Set(off)
  const out: Record<string, McpServerConfig> = {}
  for (const [name, entry] of Object.entries(servers)) {
    out[name] = hide.has(name) ? { ...entry, disabled: true } : entry
  }
  return out
}
