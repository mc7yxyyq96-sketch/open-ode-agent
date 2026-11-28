/**
 * BL-383 / BL-383b / BL-383c: the presets are the MCP catalog (Extensions → MCP catalog); POST /api/mcp/presets/:id/check
 * starts one server once to test it; POST /api/mcp/presets/check-all tests every catalog server.
 * Keyed presets (GitHub, Brave Search, Slack) keep keys in the vault / env — settings.json only stores `${ENV}`.
 * BL-383c: multi-secret cards, per-workspace off (`mcp.off` in project settings.local.json), health history under ODE_HOME.
 * Writes only the user's ~/.ode/settings.json (except workspace off → project settings.local.json). Nothing is
 * downloaded until a server is switched on and a session (or Test) starts it.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  MCP_PRESETS,
  appendMcpHealth,
  checkMcpServer,
  scrubMcpHealthError,
  expandConfig,
  hasMcpSecret,
  mcpPreset,
  mcpSecretEnv,
  presetEntry,
  presetSecrets,
  presetState,
  readMcpHealth,
  readWorkspaceMcpOff,
  setPresetEnabled,
  setWorkspaceMcpServerOff,
  WorkspaceMcpOffError,
  type McpCheckResult,
  type McpHealthEntry,
  type McpPreset,
  type McpSecretLookup,
  type McpServerConfig,
} from '@ode/core'
import type { Hono } from 'hono'
import type {
  McpPresetBody,
  McpPresetCheckAllResponse,
  McpPresetCheckResponse,
  McpPresetView,
  McpPresetWorkspaceBody,
  McpPresetsResponse,
} from './protocol'

export interface McpCatalogRouteOptions {
  home: string
  env: NodeJS.ProcessEnv
  /** vault / connection keys (cx_github, cx_web, cx_slack_*, …) — values never leave the server */
  secrets?: McpSecretLookup
  /** an MCP preset changed: reload MCP servers */
  onMcpChanged?(): Promise<void> | void
  /** BL-383: how a preset is tested (tests pass a fake; default starts it with checkMcpServer) */
  checkServer?(name: string, config: McpServerConfig, env: NodeJS.ProcessEnv): Promise<McpCheckResult>
}

/** is `npx` on PATH? (no process is started) */
export function hasNpx(env: NodeJS.ProcessEnv): boolean {
  return onPath(env, 'npx')
}

/** BL-383: is `uvx` (Python uv) on PATH? (no process is started) */
export function hasUvx(env: NodeJS.ProcessEnv): boolean {
  return onPath(env, 'uvx')
}

function onPath(env: NodeJS.ProcessEnv, cmd: string): boolean {
  const names = process.platform === 'win32' ? [`${cmd}.cmd`, `${cmd}.exe`, cmd] : [cmd]
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const n of names) {
      try {
        if (fs.statSync(path.join(dir, n)).isFile()) return true
      } catch {
        /* not here */
      }
    }
  }
  return false
}

const healthView = (e: McpHealthEntry) => ({ ok: e.ok, ms: e.ms, at: e.at, ...(e.error ? { error: e.error } : {}) })

const view = (p: McpPreset, home: string, secrets: McpSecretLookup | undefined, env: NodeJS.ProcessEnv, workspaceOff?: Set<string>): McpPresetView => {
  const st = presetState(p, home)
  const need = presetSecrets(p)
  const base: McpPresetView = {
    id: p.id,
    server: p.server,
    name: p.name,
    description: p.description,
    package: p.package,
    version: p.version,
    license: p.license,
    homepage: p.homepage,
    category: p.category,
    runner: p.runner,
    access: p.access,
    options: p.options.map((o) => ({ id: o.id, label: o.label, default: o.default })),
    enabled: st.enabled,
    custom: st.custom,
    values: st.options,
  }
  const hist = readMcpHealth(home, p.id) as McpHealthEntry[]
  if (hist.length) base.health = hist.map(healthView)
  if (workspaceOff) base.workspaceOff = workspaceOff.has(p.server)
  if (!need.length) return base
  const fields = need.map((s) => ({ vaultId: s.vaultId, env: s.env, label: s.label }))
  return {
    ...base,
    needsKey: true,
    hasKey: hasMcpSecret(p, secrets, env),
    secret: fields[0],
    secrets: fields,
  }
}

export function mcpCatalogRoutes(app: Hono, o: McpCatalogRouteOptions) {
  const secrets = o.secrets
  const mcpEnv = (): NodeJS.ProcessEnv => {
    const extra = mcpSecretEnv(secrets, o.env)
    return Object.keys(extra).length ? { ...o.env, ...extra } : o.env
  }
  const offSet = (cwd: string | undefined) => (cwd ? new Set(readWorkspaceMcpOff(cwd)) : undefined)
  const presets = (cwd?: string): McpPresetsResponse => ({
    presets: MCP_PRESETS.map((p) => view(p, o.home, secrets, o.env, offSet(cwd))),
    npx: hasNpx(o.env),
    uvx: hasUvx(o.env),
  })
  const check = o.checkServer ?? ((name, config, env) => checkMcpServer(name, config, { cwd: o.home, env }))
  // one test per preset at a time: a second click while the first download runs gets the same answer
  const checking = new Map<string, Promise<McpPresetCheckResponse>>()

  const runCheck = async (p: McpPreset): Promise<McpPresetCheckResponse> => {
    let run = checking.get(p.id)
    if (!run) {
      const entry = presetEntry(p, o.home)
      const target = entry.url ?? [entry.command, ...(entry.args ?? [])].filter(Boolean).join(' ')
      run = (async (): Promise<McpPresetCheckResponse> => {
        if (presetSecrets(p).length && !hasMcpSecret(p, secrets, o.env)) {
          const need = presetSecrets(p).map((s) => s.env).join(', ')
          const r: McpPresetCheckResponse = {
            id: p.id,
            ok: false,
            ms: 0,
            error: `needs a key (${need}) — save it on this card or Connectors, or set the env var`,
            tools: [],
            target,
          }
          r.health = appendMcpHealth(o.home, p.id, { ok: false, ms: 0, error: r.error }).map(healthView)
          return r
        }
        // expand ${ENV} with vault/env first so Test sees the same config a session would start
        const env = mcpEnv()
        const result = await check(p.server, expandConfig(entry, env), env)
        const error = scrubMcpHealthError(result.error)
        const health = appendMcpHealth(o.home, p.id, { ok: result.ok, ms: result.ms, error }).map(healthView)
        return { id: p.id, target, ok: result.ok, ms: result.ms, ...(error ? { error } : {}), ...(result.server ? { server: result.server } : {}), tools: result.tools, health }
      })().finally(() => checking.delete(p.id))
      checking.set(p.id, run)
    }
    return run
  }

  app.get('/api/mcp/presets', (c) => {
    const cwd = c.req.query('cwd')?.trim() || undefined
    return c.json(presets(cwd))
  })

  app.put('/api/mcp/presets/:id', async (c) => {
    const id = c.req.param('id')
    if (!mcpPreset(id)) return c.json({ error: `unknown preset "${id}"` }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<McpPresetBody>
    if (typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
    const options: Record<string, boolean> = {}
    if (b.options !== undefined) {
      if (!b.options || typeof b.options !== 'object' || Array.isArray(b.options)) return c.json({ error: 'options must be an object' }, 400)
      for (const [k, v] of Object.entries(b.options)) if (typeof v === 'boolean') options[k] = v
    }
    try {
      setPresetEnabled(o.home, id, b.enabled, options)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    await o.onMcpChanged?.()
    return c.json(presets())
  })

  /** BL-383c: turn a catalog server off for one project folder without removing the global entry */
  app.put('/api/mcp/presets/:id/workspace', async (c) => {
    const p = mcpPreset(c.req.param('id'))
    if (!p) return c.json({ error: `unknown preset "${c.req.param('id')}"` }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<McpPresetWorkspaceBody>
    if (typeof b.cwd !== 'string' || !b.cwd.trim()) return c.json({ error: 'cwd is required' }, 400)
    if (typeof b.off !== 'boolean') return c.json({ error: 'off must be true or false' }, 400)
    try {
      setWorkspaceMcpServerOff(b.cwd.trim(), p.server, b.off)
    } catch (e: any) {
      const status = e instanceof WorkspaceMcpOffError ? 400 : 500
      return c.json({ error: e.message }, status)
    }
    await o.onMcpChanged?.()
    return c.json(presets(b.cwd.trim()))
  })

  app.post('/api/mcp/presets/:id/check', async (c) => {
    const p = mcpPreset(c.req.param('id'))
    if (!p) return c.json({ error: `unknown preset "${c.req.param('id')}"` }, 404)
    return c.json(await runCheck(p))
  })

  /** BL-383b: Test every catalog server once (keyed ones without a key are skipped as failed-with-reason) */
  app.post('/api/mcp/presets/check-all', async (c) => {
    const t0 = Date.now()
    const results: McpPresetCheckResponse[] = []
    for (const p of MCP_PRESETS) results.push(await runCheck(p))
    const ok = results.filter((r) => r.ok).length
    const skipped = results.filter((r) => !r.ok && /needs a key/.test(r.error ?? '')).length
    const failed = results.length - ok - skipped
    return c.json({ results, ok, failed, skipped, ms: Date.now() - t0 } satisfies McpPresetCheckAllResponse)
  })
}
