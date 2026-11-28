import fs from 'node:fs'
import path from 'node:path'
import {
  type McpManager,
  type SessionStore,
  settingsFiles,
  listHooks,
  readHookLog,
  hookStats,
  hookKey,
  setWorkspaceHooksDisabled,
  usageLogPath,
  readUsage,
  buildUsageDashboard,
} from '@ode/core'
import { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { McpResponse, HooksResponse, HooksDisabledBody, UsageResponse } from './protocol'

/** What the workspace pages (MCP / Hooks / Usage) need from `createApp` (split out of app.ts, BL-342). */
export interface WorkspaceRouteDeps {
  home: string
  live: Map<string, LiveSession>
  store: SessionStore
  /** one MCP manager per workspace (shared with sessions) */
  mcp: Map<string, McpManager>
  mcpFor: (cwd: string) => McpManager
  hookLogFile: string
  /** the usage ledger (false = off) */
  usageFile: string | false
}

/** MCP status/restart, Hooks page, Usage dashboard (BL-342 extract from createApp). */
export function workspaceRoutes(app: Hono, d: WorkspaceRouteDeps): void {
  const { home, live, store, mcp, mcpFor, hookLogFile, usageFile } = d

  app.get('/api/mcp', async (c) => {
    const cwd = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const m = mcpFor(path.resolve(cwd))
    await m.start()
    return c.json({ cwd, configFiles: settingsFiles(cwd, home), servers: m.status() } satisfies McpResponse)
  })

  app.post('/api/mcp/restart', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { cwd?: string; name?: string }
    if (!b.cwd || !path.isAbsolute(b.cwd) || !b.name) return c.json({ error: 'cwd and name are required' }, 400)
    const cwd = path.resolve(b.cwd)
    // Re-read the config so edits to settings.json are picked up.
    await mcp.get(cwd)?.close()
    mcp.delete(cwd)
    const m = mcpFor(cwd)
    await m.start()
    // Idle sessions in this workspace pick up the new tool list on their next turn.
    for (const l of live.values()) if (l.cwd === cwd && !l.busy) l.session = undefined
    return c.json({ cwd, configFiles: settingsFiles(cwd, home), servers: m.status() } satisfies McpResponse)
  })

  const hooksFor = (cwd: string): HooksResponse => {
    const inv = listHooks(cwd, home)
    const runs = readHookLog(hookLogFile, { cwd, limit: 200 })
    const stats = hookStats(runs)
    return {
      cwd,
      configFiles: inv.files,
      logFile: hookLogFile,
      hooks: inv.hooks.map((h) => ({ ...h, ...(stats[hookKey(h)] ? { stats: stats[hookKey(h)] } : {}) })),
      runs: runs.slice(0, 50),
      disabled: inv.disabled,
      disabledBy: inv.disabledBy,
      localFile: path.join(cwd, '.ode', 'settings.local.json'),
    }
  }
  app.get('/api/hooks', (c) => {
    const cwd = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    return c.json(hooksFor(path.resolve(cwd)))
  })
  app.post('/api/hooks/disabled', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<HooksDisabledBody>
    if ( typeof b.cwd !== 'string' || !path.isAbsolute(b.cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (typeof b.disabled !== 'boolean') return c.json({ error: 'disabled must be a boolean' }, 400)
    const cwd = path.resolve(b.cwd)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: 'cwd is not a directory' }, 400)
    try {
      setWorkspaceHooksDisabled(cwd, b.disabled)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    // Idle sessions in this workspace rebuild with the new hook settings on their next turn.
    for (const l of live.values()) if (l.cwd === cwd && !l.busy) l.session = undefined
    return c.json(hooksFor(cwd))
  })

  app.get('/api/usage', (c) => {
    const q = (k: string) => c.req.query(k)
    const days = Number(q('days') ?? 14)
    if (!Number.isFinite(days) || days < 1 || days > 366) return c.json({ error: 'days must be 1..366' }, 400)
    const tz = q('tz') === undefined ? undefined : Number(q('tz'))
    if (tz !== undefined && (!Number.isFinite(tz) || Math.abs(tz) > 14 * 60)) return c.json({ error: 'tz must be minutes east of UTC' }, 400)
    const cwd = q('cwd') || undefined
    if (cwd && !path.isAbsolute(cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const file = usageFile || usageLogPath(home)
    // a day of slack either side of the zone; buildUsageDashboard does the exact local-day cut
    const recs = usageFile ? readUsage(file, new Date(Date.now() - (days + 1) * 86400_000)) : []
    const d = buildUsageDashboard(recs, { days, tzOffsetMin: tz, cwd: cwd && path.resolve(cwd) })
    const metas = new Map(d.sessions.length ? store.list().map((m) => [m.id, m] as const) : [])
    const res: UsageResponse = {
      ...d,
      file,
      cwd: cwd && path.resolve(cwd),
      sessions: d.sessions.map((s) => {
        const meta = metas.get(s.sessionId)
        return { ...s, title: meta?.title, exists: !!meta }
      }),
    }
    return c.json(res)
  })
}
