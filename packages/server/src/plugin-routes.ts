import path from 'node:path'
import {
  listPlugins,
  installPlugin,
  previewPlugin,
  updatePlugin,
  removePlugin,
  isGitSource,
  INSTALL_STEPS,
  type InstallProgress,
  inspectPlugin,
  setPluginEnabled,
  setPluginSkillEnabled,
  trustPluginHooks,
  untrustPluginHooks, PluginError,
} from '@ode/core'
import type { Hono } from 'hono'
import type { SessionStore } from '@ode/core'
import type { LiveSession } from './live-session'
import type {
  SkillSummary,
  PluginSummary,
  PluginTrustBody,
  PluginEnabledBody,
  PluginInstallBody,
  PluginOp,
  PluginOpsResponse,
  PluginPreviewResponse,
} from './protocol'

/** Skills (BL-080) and plugins: list, trust, enable, install / update / remove as polled operations (BL-080b) (BL-342: split out of app.ts, routes unchanged) */
export interface PluginRoutesDeps {
  home: string
  env: NodeJS.ProcessEnv
  live: Map<string, LiveSession>
  store: SessionStore
  skillsFor: (cwd: string, only?: string[]) => Array<{ name: string; description: string; source?: string; [k: string]: any }>
}

export function pluginRoutes(app: Hono, d: PluginRoutesDeps) {
  const { home, env, live, store, skillsFor } = d
  app.get('/api/skills', (c) => {
    const cwd = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const sid = c.req.query('session') // the chat's plugins pick
    const liveS = sid ? live.get(sid) : undefined
    const meta = sid ? store.get(sid)?.meta : undefined
    const only = sid ? (liveS?.plugins ?? (meta?.plugins as string[] | undefined)) : undefined
    const list = skillsFor(path.resolve(cwd), Array.isArray(only) ? only : undefined)
    return c.json(list.map((s): SkillSummary => ({ name: s.name, description: s.description, path: s.path, root: s.root, ...(s.plugin ? { plugin: s.plugin } : {}) })))
  })

  /** BL-081: one installed plugin as the API shows it (skillInfo includes disabled skills, so the UI can toggle them) */
  function pluginSummary(p: ReturnType<typeof listPlugins>[number]): PluginSummary {
    const m = p.contents?.manifest
    let all = p.contents?.skills ?? []
    if (p.contents && p.disabledSkills.length) {
      try {
        all = inspectPlugin(p.dir, { env }).skills
      } catch {
        /* keep the enabled ones */
      }
    }
    const off = new Set(p.disabledSkills)
    const short = (n: string) => (n.startsWith(`${p.name}:`) ? n.slice(p.name.length + 1) : n)
    const author = typeof m?.author === 'string' ? m.author : m?.author?.name
    return {
      name: p.name,
      version: p.version ?? '',
      description: m?.description ?? '',
      source: p.source.type === 'git' ? `${p.source.url}${p.source.ref ? '#' + p.source.ref : ''}` : p.source.path,
      ...(p.commit ? { commit: p.commit } : {}),
      installedAt: p.installedAt,
      enabled: p.enabled,
      status: p.status,
      ...(p.problem ? { problem: p.problem } : {}),
      disabledSkills: p.disabledSkills,
      skills: p.contents?.skills.map((s) => s.name) ?? [],
      commands: p.contents?.commands.map((x) => x.name) ?? [],
      agents: p.contents?.agents.map((a) => a.name) ?? [],
      mcpServers: Object.keys(p.contents?.mcpServers ?? {}),
      hasHooks: p.contents?.hasHooks ?? false,
      hooks: p.hooks,
      hookCommands: p.contents?.hookCommands ?? [],
      digest: p.digest,
      missingEnv: p.contents?.missingEnv ?? [],
      ...(author ? { author } : {}),
      ...(typeof m?.homepage === 'string' ? { homepage: m.homepage } : typeof m?.repository === 'string' ? { homepage: m.repository } : {}), ...(typeof m?.license === 'string' ? { license: m.license } : {}),
      keywords: Array.isArray(m?.keywords) ? m.keywords.filter((k): k is string => typeof k === 'string').slice(0, 12) : [],
      examples: Array.isArray(m?.examples) ? m.examples.filter((k): k is string => typeof k === 'string').slice(0, 8) : [],
      skillInfo: all.map((s) => ({ name: short(s.name), description: s.description, enabled: !off.has(short(s.name)) })).sort((a, b) => a.name.localeCompare(b.name)),
      commandInfo: (p.contents?.commands ?? []).map((x) => ({ name: x.name, description: x.description, ...(x.argumentHint ? { argumentHint: x.argumentHint } : {}) })),
      agentInfo: (p.contents?.agents ?? []).map((a) => ({ name: a.name, description: a.description, tools: a.tools })),
      ...(p.marketplace ? { marketplace: p.marketplace } : {}),
      errors: p.contents?.errors ?? [],
    }
  }

  /** BL-080c: trust a plugin's hooks (pinned to its current files, or the `digest` the client reviewed) or stop trusting them */
  app.post('/api/plugins/:name/trust', async (c) => {
    const name = c.req.param('name')
    const b = (await c.req.json().catch(() => ({}))) as Partial<PluginTrustBody>
    if (typeof b.trusted !== 'boolean') return c.json({ error: 'trusted must be a boolean' }, 400)
    if (b.digest !== undefined && typeof b.digest !== 'string') return c.json({ error: 'digest must be a string' }, 400)
    try {
      if (b.trusted) trustPluginHooks(name, home, { digest: b.digest || undefined })
      else untrustPluginHooks(name, home)
    } catch (e: any) {
      return c.json({ error: e.message }, e instanceof PluginError && /not installed/.test(e.message) ? 404 : 409)
    }
    pluginsChanged()
    const plugin = listPlugins(home, { env }).find((p) => p.name === name)
    return c.json({ plugin: plugin && pluginSummary(plugin) })
  })

  /** BL-081: turn an installed plugin, or one of its skills, on or off. Idle sessions pick it up on their next turn; MCP servers on restart. */
  app.post('/api/plugins/:name/enabled', async (c) => {
    const name = c.req.param('name')
    const b = (await c.req.json().catch(() => ({}))) as Partial<PluginEnabledBody>
    if (typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be a boolean' }, 400)
    if (b.skill !== undefined && (typeof b.skill !== 'string' || !b.skill)) return c.json({ error: 'skill must be a non-empty string' }, 400)
    try {
      if (b.skill) setPluginSkillEnabled(name, b.skill, b.enabled, home)
      else setPluginEnabled(name, b.enabled, home)
    } catch (e: any) {
      return c.json({ error: e.message }, e instanceof PluginError && /not installed/.test(e.message) ? 404 : 400)
    }
    pluginsChanged()
    const plugin = listPlugins(home, { env }).find((p) => p.name === name)
    return c.json({ plugin: plugin && pluginSummary(plugin) })
  })

  // ------------------------------------------------------------------------------------------------------------
  // BL-080b: install (preview, then a polled op with progress), update, remove

  const pluginOps = new Map<string, PluginOp>()
  const PLUGIN_OPS_KEPT = 20
  const runningOp = () => [...pluginOps.values()].find((x) => x.status === 'running')
  /** a local source must be absolute (or ~); the server's own cwd means nothing to a client */
  function checkSource(b: Partial<PluginInstallBody>): string | undefined {
    if (typeof b.source !== 'string' || !b.source.trim()) return 'source must be a folder path or a git URL'
    if (b.ref !== undefined && typeof b.ref !== 'string') return 'ref must be a string'
    if (b.digest !== undefined && typeof b.digest !== 'string') return 'digest must be a string'
    const src = b.source.trim()
    if (!isGitSource(src) && !path.isAbsolute(src) && !/^~(\/|$)/.test(src)) return 'a local plugin folder must be an absolute path (or start with ~)'
    return undefined
  }
  const sourceLabel = (s: { type: 'path'; path: string } | { type: 'git'; url: string; ref?: string } | { type: 'index'; path: string; url?: string }) =>
    s.type === 'git' ? `${s.url}${s.ref ? `#${s.ref}` : ''}` : s.type === 'index' ? s.url || s.path : s.path
  /** plugins changed: idle sessions rebuild on their next turn (MCP servers change after a restart) */
  const pluginsChanged = () => {
    for (const l of live.values()) if (!l.busy) l.session = undefined
  }

  function startOp(kind: PluginOp['kind'], target: string, git: boolean, run: (onProgress: (p: InstallProgress) => void) => Promise<{ name: string; replaced: boolean; previousVersion?: string; previousCommit?: string }>): PluginOp {
    const op: PluginOp = {
      id: crypto.randomUUID(),
      kind,
      target,
      ...(kind === 'update' ? { name: target } : {}),
      status: 'running',
      steps: [],
      plan: INSTALL_STEPS.map((x) => x.step).filter((x) => git || (x !== 'checkout')),
      startedAt: new Date().toISOString(),
    }
    pluginOps.set(op.id, op)
    for (const old of [...pluginOps.values()].filter((x) => x.status !== 'running').slice(0, Math.max(0, pluginOps.size - PLUGIN_OPS_KEPT))) pluginOps.delete(old.id)
    const label = (s: InstallProgress['step']) => INSTALL_STEPS.find((x) => x.step === s)?.label ?? s
    void run((p) => {
      op.steps.push({ step: p.step, label: label(p.step), message: p.message, at: new Date().toISOString() })
      if (p.step === 'copy' && !op.name) op.name = p.message.replace(/^Copying /, '')
    })
      .then((r) => {
        op.name = r.name
        op.replaced = r.replaced
        if (r.previousVersion || r.previousCommit) op.previous = { ...(r.previousVersion ? { version: r.previousVersion } : {}), ...(r.previousCommit ? { commit: r.previousCommit } : {}) }
        const pl = listPlugins(home, { env }).find((x) => x.name === r.name)
        if (pl) op.plugin = pluginSummary(pl)
        op.status = 'done'
        pluginsChanged()
      })
      .catch((e: any) => {
        op.status = 'failed'
        op.error = String(e?.message ?? e)
      })
      .finally(() => {
        op.finishedAt = new Date().toISOString()
      })
    return op
  }

  app.post('/api/plugins/preview', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<PluginInstallBody>
    const bad = checkSource(b)
    if (bad) return c.json({ error: bad }, 400)
    try {
      const p = await previewPlugin({ home, source: b.source!.trim(), ref: b.ref || undefined })
      const m = p.contents.manifest
      const author = typeof m.author === 'string' ? m.author : m.author?.name
      const short = (n: string) => n.slice(p.name.length + 1)
      const res: PluginPreviewResponse = {
        name: p.name,
        ...(p.version ? { version: p.version } : {}),
        description: typeof m.description === 'string' ? m.description : '',
        ...(author ? { author } : {}),
        ...(typeof m.license === 'string' ? { license: m.license } : {}),
        source: sourceLabel(p.source),
        ...(p.commit ? { commit: p.commit } : {}),
        digest: p.digest,
        files: p.files,
        skills: p.contents.skills.map((s) => ({ name: short(s.name), description: s.description })),
        commands: p.contents.commands.map((x) => ({ name: x.name, description: x.description, ...(x.argumentHint ? { argumentHint: x.argumentHint } : {}) })),
        agents: p.contents.agents.map((a) => ({ name: a.name, description: a.description })),
        mcpServers: Object.keys(p.contents.mcpServers),
        hookCommands: p.hookCommands,
        missingEnv: p.contents.missingEnv,
        errors: p.contents.errors,
        ...(p.installed ? { installed: { ...(p.installed.version ? { version: p.installed.version } : {}), ...(p.installed.commit ? { commit: p.installed.commit } : {}), source: sourceLabel(p.installed.source), digest: p.installed.digest, sameDigest: p.installed.digest === p.digest } } : {}),
      }
      return c.json(res)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })

  app.post('/api/plugins/install', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<PluginInstallBody>
    const bad = checkSource(b)
    if (bad) return c.json({ error: bad }, 400)
    if (b.force !== undefined && typeof b.force !== 'boolean') return c.json({ error: 'force must be a boolean' }, 400)
    const busy = runningOp()
    if (busy) return c.json({ error: `another plugin ${busy.kind} is running (${busy.name ?? busy.target})`, op: busy }, 409)
    const source = b.source!.trim()
    const op = startOp('install', source, isGitSource(source), (onProgress) =>
      installPlugin({ home, source, ref: b.ref || undefined, digest: b.digest || undefined, force: !!b.force, trustHooks: b.trustHooks === true, onProgress }),
    )
    return c.json({ op }, 202)
  })

  app.post('/api/plugins/:name/update', async (c) => {
    const name = c.req.param('name')
    const b = (await c.req.json().catch(() => ({}))) as { ref?: unknown }
    if (b.ref !== undefined && typeof b.ref !== 'string') return c.json({ error: 'ref must be a string' }, 400)
    const p = listPlugins(home, { env }).find((x) => x.name === name)
    if (!p) return c.json({ error: `${name} is not installed` }, 404)
    const busy = runningOp()
    if (busy) return c.json({ error: `another plugin ${busy.kind} is running (${busy.name ?? busy.target})`, op: busy }, 409)
    const op = startOp('update', name, p.source.type === 'git', (onProgress) => updatePlugin(name, { home, ref: (b.ref as string) || undefined, onProgress }))
    return c.json({ op }, 202)
  })

  /** uninstall: the store copy and the registry entry (never the source folder) */
  app.delete('/api/plugins/:name', (c) => {
    const name = c.req.param('name')
    const busy = runningOp()
    if (busy && (busy.name === name || !busy.name)) return c.json({ error: `a plugin ${busy.kind} is running` }, 409)
    try {
      removePlugin(name, home)
    } catch (e: any) {
      return c.json({ error: e.message }, e instanceof PluginError && /not installed/.test(e.message) ? 404 : 400)
    }
    pluginsChanged()
    return c.json({ removed: name })
  })

  app.get('/api/plugins/ops', (c) => {
    const res: PluginOpsResponse = { ops: [...pluginOps.values()].reverse() }
    return c.json(res)
  })
  app.get('/api/plugins/ops/:id', (c) => {
    const op = pluginOps.get(c.req.param('id'))
    return op ? c.json(op) : c.json({ error: 'no such operation' }, 404)
  })
  return { pluginSummary, sourceLabel }
}
