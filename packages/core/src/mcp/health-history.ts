/**
 * BL-383c: last N MCP catalog check results per server (ok/fail, latency, timestamp, short error).
 * Stored under ~/.ode/mcp/health.json. Never stores secrets — errors are truncated and scrubbed.
 */
import fs from 'node:fs'
import { writeTextAtomic } from '../settings-text'
import path from 'node:path'

export interface McpHealthEntry {
  ok: boolean
  /** connect + list tools, ms */
  ms: number
  /** ISO timestamp */
  at: string
  /** short failure reason (no secrets) */
  error?: string
}

const MAX = 15
const fileOf = (home: string) => path.join(home, '.ode', 'mcp', 'health.json')

/** strip anything that looks like a token / key from a short error string */
export function scrubMcpHealthError(err: string | undefined): string | undefined {
  if (!err) return undefined
  let s = err.replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/gi, '[redacted]')
  s = s.replace(/\bghp_[A-Za-z0-9]{8,}/g, '[redacted]')
  s = s.replace(/\bBSA[A-Za-z0-9_-]{8,}/g, '[redacted]')
  s = s.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
  return s.slice(0, 200)
}

function readAll(home: string): Record<string, McpHealthEntry[]> {
  const f = fileOf(home)
  if (!fs.existsSync(f)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, McpHealthEntry[]> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue
      out[k] = v
        .filter((e): e is McpHealthEntry => !!e && typeof e === 'object' && typeof (e as McpHealthEntry).ok === 'boolean')
        .map((e) => ({
          ok: !!(e as McpHealthEntry).ok,
          ms: Math.max(0, Math.round(Number((e as McpHealthEntry).ms) || 0)),
          at: typeof (e as McpHealthEntry).at === 'string' ? (e as McpHealthEntry).at : new Date(0).toISOString(),
          ...((e as McpHealthEntry).error ? { error: scrubMcpHealthError(String((e as McpHealthEntry).error)) } : {}),
        }))
        .slice(-MAX)
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(home: string, all: Record<string, McpHealthEntry[]>) {
  const f = fileOf(home)
  writeTextAtomic(f, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 })
}

/** history for one catalog server id (newest last), or all when id omitted */
export function readMcpHealth(home: string, id?: string): McpHealthEntry[] | Record<string, McpHealthEntry[]> {
  const all = readAll(home)
  return id === undefined ? all : (all[id] ?? [])
}

/** append one check result; caps at last MAX per server; never stores secrets */
export function appendMcpHealth(
  home: string,
  id: string,
  entry: { ok: boolean; ms: number; error?: string; at?: string | number | Date },
): McpHealthEntry[] {
  const key = id.trim()
  if (!key) return []
  const all = readAll(home)
  const next: McpHealthEntry = {
    ok: !!entry.ok,
    ms: Math.max(0, Math.round(Number(entry.ms) || 0)),
    at: entry.at instanceof Date ? entry.at.toISOString() : typeof entry.at === 'number' ? new Date(entry.at).toISOString() : typeof entry.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
    ...(entry.error ? { error: scrubMcpHealthError(entry.error) } : {}),
  }
  const list = [...(all[key] ?? []), next].slice(-MAX)
  all[key] = list
  writeAll(home, all)
  return list
}
