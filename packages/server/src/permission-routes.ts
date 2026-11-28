import fs from 'node:fs'
import {
  readPermissionAuditPage,
  summarizeAudit,
  type PermissionAuditEntry,
  loadSettings,
  settingsFiles,
  PERMISSION_MODES,
  PermissionEngine,
  parseCallCheck,
  type CommandExplanation,
  type CommandShell,
  ruleProblem,
  planRuleFileChange,
  writeRuleFile,
  RuleFileError,
  type RuleFileOp,
  type PermissionMode,
  type PermissionRules,
  type SessionStore,
  resolveSandbox,
  execApprovalFor,
  type SandboxSupport,
  mergeRules,
  rulesFileProblem,
} from '@ode/core'
import { Hono } from 'hono'
import type {
  PermissionAuditResponse,
  PermissionAuditAllResponse,
  PermissionAuditChat,
  PermissionRulesResponse,
  PermissionCheckBody,
  PermissionCheckResponse,
  PermissionRuleChangeBody,
  PermissionRuleChangeResponse,
  PermissionRuleRef,
} from './protocol'
import type { LiveSession } from './live-session'
import { permissionRuleSources } from './permission-helpers'

/** What permission routes need from `createApp` (split out of app.ts, BL-342). */
export interface PermissionRouteDeps {
  home: string
  live: Map<string, LiveSession>
  store: SessionStore
  getLive: (id: string) => LiveSession | undefined
  auditFile: string
  env: NodeJS.ProcessEnv
  sandboxSupport: () => SandboxSupport
}

export type ApplyRuleChange = (
  l: LiveSession,
  remove: PermissionRuleRef | undefined,
  add: PermissionRuleRef | undefined,
) =>
  | { changed: boolean; plans: Array<{ file: string; next: Record<string, unknown> }> }
  | { error: string; code?: string; status: 400 | 409 }

export type RuleFilesFn = (cwd: string) => PermissionRulesResponse['files']

/**
 * Permission audit + rules panel + check routes (BL-097 / BL-214 / BL-216 / BL-227 / BL-234 / BL-280).
 * Returns helpers `createApp` still needs for ensureSession / followRules.
 */
export function permissionRoutes(app: Hono, d: PermissionRouteDeps): {
  applyRuleChange: ApplyRuleChange
  ruleFiles: RuleFilesFn
} {
  const { home, live, store, getLive, auditFile, env, sandboxSupport } = d

  /** BL-234: `?until=` as ms since epoch (a number or an ISO time); anything unreadable means "the newest" */
  const auditUntil = (v: string | undefined): number | undefined => {
    if (!v) return undefined
    const t = /^\d+$/.test(v) ? Number(v) : Date.parse(v)
    return Number.isFinite(t) ? t : undefined
  }

  /**
   * BL-227: who allowed what, when — across every chat (the desktop panel's "All chats" view). Newest `limit` entries
   * (default 1000, at most 5000), oldest first, with each chat's title; a chat deleted since is marked `missing`.
   */
  app.get('/api/permissions', (c) => {
    const n = Number(c.req.query('limit') ?? 1000)
    const limit = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 5000) : 1000
    // BL-234: ?until=<ms> pages back from the oldest decision on screen; `earlier` says how many older ones match
    const { entries, earlier }: { entries: PermissionAuditEntry[]; earlier: number } = readPermissionAuditPage(auditFile, { limit, until: auditUntil(c.req.query('until')) })
    const metas = new Map(store.list().map((m) => [m.id, m]))
    const chats: PermissionAuditChat[] = []
    for (const id of new Set(entries.map((e) => e.sessionId))) {
      const m = metas.get(id)
      chats.push(m ? { id, ...(m.title ? { title: m.title } : {}), cwd: m.cwd } : { id, missing: true })
    }
    const res: PermissionAuditAllResponse = { entries, summary: summarizeAudit(entries), chats, earlier }
    return c.json(res)
  })

  /** BL-097: who allowed what, when — for this session and its sub-agents */
  app.get('/api/sessions/:id/permissions', (c) => {
    const id = c.req.param('id')
    if (!store.get(id)) return c.json({ error: 'not found' }, 404)
    const n = Number(c.req.query('limit') ?? 500)
    const limit = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 5000) : 500
    const { entries, earlier } = readPermissionAuditPage(auditFile, { sessionId: id, limit, until: auditUntil(c.req.query('until')) })
    const res: PermissionAuditResponse = { sessionId: id, entries, summary: summarizeAudit(entries), earlier }
    return c.json(res)
  })

  /**
   * BL-214: the permission engine a chat's commands go through now: the live session's own (it has the "don't ask
   * again" rules), or one built the same way from the settings files when the chat hasn't started yet.
   */
  function permEngineFor(l: LiveSession, o: { shell?: CommandShell; mode?: PermissionMode } = {}) {
    const own = l.session?.permissions
    // BL-218: a chat with its own engine never re-reads the files here (a file broken by hand mustn't break the panel)
    const settings = own ? undefined : loadSettings(l.cwd, home)
    const rules = own ? own.rules() : (settings!.permissions ?? {})
    const mode = o.mode ?? own?.mode ?? l.mode
    const execApproval = own ? own.execApproval : execApprovalFor(resolveSandbox(settings!.sandbox, undefined, { home, support: sandboxSupport(), env }))
    const engine = new PermissionEngine({ mode, rules, cwd: l.cwd, ...(execApproval ? { execApproval } : {}), ...(o.shell ? { shell: o.shell } : own ? { shell: own.shell } : {}) })
    return { engine, rules, mode }
  }

  /** BL-214: the settings files a chat's rules come from, user first */
  function ruleFiles(cwd: string): PermissionRulesResponse['files'] {
    const files = settingsFiles(cwd, home)
    return [
      { source: 'user', path: files[0]! },
      { source: 'project', path: files[2]! },
      { source: 'local', path: files[3]! },
    ].map((f) => ({ ...(f as { source: 'user' | 'project' | 'local'; path: string }), exists: fs.existsSync(f.path) }))
  }
  const ruleFilePaths = (cwd: string) => ruleFiles(cwd).map((f) => f.path)

  function rulesResponse(l: LiveSession): PermissionRulesResponse {
    // BL-218: a file edited by hand since the last look is picked up first (and a broken one is reported)
    const follower = l.rulesFollower
    follower?.check()
    const problem = follower ? follower.error() : rulesFileProblem(ruleFilePaths(l.cwd))
    const built = permEngineFor(l)
    const fileList = ruleFiles(l.cwd)
    const brokenSource = problem ? fileList.find((f) => f.path === problem.file)?.source : undefined
    return {
      sessionId: l.id,
      mode: built.mode,
      shell: built.engine.shell,
      // with a follower, the chat's own rules are known exactly; rules kept from a broken file stay with that file
      rules: permissionRuleSources(built.rules, fileList, follower ? { own: follower.ownRules(), ...(brokenSource ? { unknown: brokenSource } : {}) } : undefined),
      files: fileList,
      ...(built.engine.execApproval ? { execApproval: built.engine.execApproval } : {}),
      ...(problem ? { rulesError: { ...problem, ...(brokenSource ? { source: brokenSource } : {}), kept: !!follower } } : {}),
    }
  }

  /**
   * BL-216: add and/or remove one rule (the Permissions panel; BL-280 also "always allow" saved to a settings file).
   * Every open chat whose rules come from a changed file gets the new rules at once, keeping its own chat rules.
   */
  function applyRuleChange(
    l: LiveSession,
    remove: PermissionRuleRef | undefined,
    add: PermissionRuleRef | undefined,
  ): { changed: boolean; plans: Array<{ file: string; next: Record<string, unknown> }> } | { error: string; code?: string; status: 400 | 409 } {
    const own = l.session?.permissions
    if ((remove?.source === 'session' || add?.source === 'session') && !own) return { error: 'This chat has no rules of its own yet. Send a message first, or save the rule to a settings file.', status: 409 as const }

    // the "This chat" rules of every open chat, before any file changes (they're what's left after the files)
    const chatOnly = new Map<LiveSession, Required<PermissionRules>>()
    for (const x of live.values()) {
      if (!x.session) continue
      try {
        // BL-218: the follower knows them exactly (a rule removed from a file by hand isn't mistaken for the chat's)
        x.rulesFollower?.check()
        if (x.rulesFollower) {
          chatOnly.set(x, x.rulesFollower.ownRules())
          continue
        }
        const mine = permissionRuleSources(x.session.permissions.rules(), ruleFiles(x.cwd)).filter((r) => r.source === 'session')
        chatOnly.set(x, { allow: mine.filter((r) => r.list === 'allow').map((r) => r.rule), ask: mine.filter((r) => r.list === 'ask').map((r) => r.rule), deny: mine.filter((r) => r.list === 'deny').map((r) => r.rule) })
      } catch {}
    }
    // plan every file write first, so an edit across two files writes both or neither
    const fileOf = (src: 'user' | 'project' | 'local') => ruleFiles(l.cwd).find((f) => f.source === src)!.path
    const ops = new Map<string, RuleFileOp[]>()
    if (remove && remove.source !== 'session') ops.set(fileOf(remove.source), [{ op: 'remove', list: remove.list, rule: remove.rule }])
    if (add && add.source !== 'session') ops.set(fileOf(add.source), [...(ops.get(fileOf(add.source)) ?? []), { op: 'add', list: add.list, rule: add.rule }])
    const plans: Array<{ file: string; next: Record<string, unknown> }> = []
    let changed = false
    try {
      for (const [file, list] of ops) {
        const p = planRuleFileChange(file, list)
        if (p.changed) plans.push({ file, next: p.next }), (changed = true)
      }
    } catch (e: any) {
      return { error: e?.message ?? String(e), ...(e instanceof RuleFileError ? { code: e.code as string } : {}), status: e instanceof RuleFileError && e.code === 'not_found' ? (409 as const) : (400 as const) }
    }
    // this chat's own rules
    const mine = chatOnly.get(l)
    if (mine && remove?.source === 'session') {
      const i = mine[remove.list].indexOf(remove.rule)
      if (i < 0) return { error: `${remove.rule} isn't one of this chat's rules any more`, code: 'not_found', status: 409 as const }
      mine[remove.list].splice(i, 1)
      changed = true
    }
    if (mine && add?.source === 'session' && !mine[add.list].includes(add.rule)) mine[add.list].push(add.rule), (changed = true)
    for (const p of plans) writeRuleFile(p.file, p.next)
    // hand the new rules to every open chat (the files changed may apply to all of them)
    for (const [x, keep] of chatOnly) {
      if (!x.session) continue
      try {
        const base = loadSettings(x.cwd, home).permissions ?? {}
        x.session.permissions.setRules(mergeRules(base, keep))
        // BL-218: the panel's own write is not an outside change
        x.rulesFollower?.adopt(base)
      } catch {
        // a settings file another chat reads is broken: that chat keeps its rules until it restarts
      }
    }
    return { changed, plans }
  }

  /** BL-214: the rules in force for this chat, with where each one comes from */
  app.get('/api/sessions/:id/permissions/rules', (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    try {
      return c.json(rulesResponse(l))
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
  })

  /**
   * BL-216: add, remove or edit (remove + add) one rule from the Permissions panel. Files keep their other keys.
   * Every open chat whose rules come from a changed file gets the new rules at once (from its next tool call, even
   * mid-turn), keeping its own "This chat" rules. "session" rules change only this chat's engine.
   */
  app.post('/api/sessions/:id/permissions/rules/change', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<PermissionRuleChangeBody>
    const sources = ['user', 'project', 'local', 'session']
    const bad = (r: unknown, what: string): string | undefined => {
      if (r === undefined) return undefined
      const x = r as Partial<PermissionRuleRef>
      if (!x || typeof x !== 'object') return `${what} must be an object`
      if (!(['allow', 'ask', 'deny'] as unknown[]).includes(x.list)) return `${what}.list must be allow, ask or deny`
      if (!sources.includes(x.source as string)) return `${what}.source must be user, project, local or session`
      if (typeof x.rule !== 'string' || !x.rule.trim()) return `${what}.rule is required`
      if (what === 'add') {
        const p = ruleProblem(x.rule)
        if (p) return p
      }
      return undefined
    }
    const err = bad(b.remove, 'remove') ?? bad(b.add, 'add') ?? (!b.remove && !b.add ? 'remove or add is required' : undefined)
    if (err) return c.json({ error: err }, 400)
    const remove = b.remove ? { ...b.remove, rule: b.remove.rule } : undefined
    const add = b.add ? { ...b.add, rule: b.add.rule.trim() } : undefined
    const r = applyRuleChange(l, remove, add)
    if ('error' in r) return c.json({ error: r.error, ...(r.code ? { code: r.code } : {}) }, r.status)
    const { changed, plans } = r
    try {
      const res: PermissionRuleChangeResponse = { ...rulesResponse(l), changed, wrote: plans.map((p) => p.file) }
      return c.json(res)
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
  })

  /** BL-214: what would happen if the agent ran this command in this chat now — nothing is run */
  app.post('/api/sessions/:id/permissions/check', async (c) => {
    const l = getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<PermissionCheckBody>
    if (typeof b.command !== 'string' || !b.command.trim()) return c.json({ error: 'command is required' }, 400)
    if (b.command.length > 4000) return c.json({ error: 'command is too long' }, 400)
    if (b.shell !== undefined && !(['bash', 'powershell', 'cmd'] as string[]).includes(b.shell)) return c.json({ error: 'shell must be bash, powershell or cmd' }, 400)
    if (b.mode !== undefined && !(PERMISSION_MODES as string[]).includes(b.mode)) return c.json({ error: `mode must be one of ${PERMISSION_MODES.join(', ')}` }, 400)
    l.rulesFollower?.check() // BL-218
    let built: ReturnType<typeof permEngineFor>
    try {
      built = permEngineFor(l, { ...(b.shell ? { shell: b.shell } : {}), ...(b.mode ? { mode: b.mode } : {}) })
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    const command = b.command.trim()
    if (b.tool !== undefined && (typeof b.tool !== 'string' || !/^[A-Za-z][\w-]*$/.test(b.tool))) return c.json({ error: 'tool must be a tool name' }, 400)
    // BL-217: a file / web / MCP tool call (`Edit(src/app.ts)`, an address, `mcp__github__…`) or a shell command
    const call = b.tool ? { tool: b.tool, target: command } : parseCallCheck(command)
    let explanation: CommandExplanation
    try {
      explanation = call ? built.engine.explainCall(call.tool, call.target) : built.engine.explainCommand(command)
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e) }, 400)
    }
    const res: PermissionCheckResponse = { command, mode: built.mode, explanation }
    return c.json(res)
  })

  return { applyRuleChange, ruleFiles }
}
