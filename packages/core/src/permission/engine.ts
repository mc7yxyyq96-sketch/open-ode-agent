import { saRiskToolTouch } from '../safety/risk-switches'
import path from 'node:path'
import { splitBashCommand } from './bash-parse'
import { commandForms, commandHead, splitShellCommand, windowsCdTarget, windowsSafetyCheck, type CommandShell } from './ps-parse'
import { currentShell } from '../sandbox/shell'
import { bashRuleForms, matchCommand, matchPath, matchToolName, parseRule, type Rule } from './rules'
import { EDIT_PATH_TOOLS, READ_PATH_TOOLS, callTool, siteOf } from './call-check'
import os from 'node:os'
import { outboundCheck } from './outbound'
import { OUTSIDE_SANDBOX_RULE, dangerAnywhere, isSafeFilter, outsideMatches, ruleFor, stripQuotedHeredocs } from './outside-sandbox'
import { bashSafety, innerCommands } from './bash-danger'

export type PermissionMode = 'default' | 'plan' | 'acceptEdits' | 'auto' | 'fullAccess'
export const PERMISSION_MODES: PermissionMode[] = ['default', 'plan', 'acceptEdits', 'auto', 'fullAccess']
export type Decision = 'allow' | 'ask' | 'deny'

export interface PermissionRules {
  allow?: string[]
  ask?: string[]
  deny?: string[]
}

/** What the engine needs to know about a pending tool call. */
export interface PermissionSubject {
  tool: string
  kind: 'read' | 'edit' | 'exec'
  /** absolute paths touched by the call */
  paths?: string[]
  /** shell command for exec tools */
  command?: string
  /** the folder the command starts in when it is not the workspace itself (the agent shell's `cd`), absolute */
  cwd?: string
  /** BL-091: the call asks to run outside the OS sandbox; the reason the model gave. Always needs the user's approval. */
  outsideSandbox?: string
  /**
   * BL-098: a browser action on a real site that pays, sends, signs in, changes an account or deletes something.
   * Always needs the user's approval (one call at a time; rules, modes and hooks can't approve it).
   */
  sensitive?: { category: string; reason: string; site?: string }
  /** BL-115e slice 3: the site a web tool reads (WebFetch); rules `WebFetch(domain:example.com)` / `(domain:*.example.com)` match it */
  host?: string
}

/** BL-213: `explainCommand` result */
export interface CommandExplanation {
  shell: CommandShell
  /** false: the line couldn't be read safely for this shell (the result asks) */
  parsed: boolean
  commands: Array<{ command: string; forms: string[]; rule?: { list: 'deny' | 'ask' | 'allow'; raw: string }; workspaceCd?: boolean; /** plain output filter (head, tail, wc, …) after a real command: no rule of its own */ safeFilter?: boolean }>
  result: PermissionResult
  /** BL-217: set when a tool call other than a shell command was checked (commands is then empty) */
  call?: CallExplanation
}

/** BL-217: what was checked for a file / web / MCP tool call, and the rule that decided it */
export interface CallExplanation {
  tool: string
  kind: 'read' | 'edit' | 'exec'
  /** false: not a tool Ode Agent knows (checked as a call without a target) */
  known: boolean
  /** absolute file path checked (file tools) */
  path?: string
  /** the path as rules see it: relative to the project, or absolute when outside it */
  relPath?: string
  /** the file is outside the project folder */
  outside?: boolean
  /** the site checked (WebFetch) */
  host?: string
  /** rule names that apply to this tool, e.g. Write → Write, Edit */
  ruleNames: string[]
  /** the rule that decided it (deny first, then ask, then allow) */
  rule?: { list: 'deny' | 'ask' | 'allow'; raw: string }
  /** a rule for this call, to allow or deny ones like it next time */
  suggest: string
}

export interface PermissionResult {
  decision: Decision
  reason: string
  /** a built-in safety check asked (sudo, rm -rf, …); hooks can't auto-approve these */
  safety?: boolean
  /**
   * BL-280: a command asked to run outside the sandbox and may be allowed for good with this rule
   * (`BashOutsideSandbox(ssh admin@host *)`); unset = this one can only be approved once
   */
  alwaysRule?: string
}

const RULE_ALIASES: Record<string, string[]> = {
  // An `Edit(...)` rule governs every file-mutating tool, a `Read(...)` rule every file-reading tool.
  Edit: EDIT_PATH_TOOLS,
  Read: READ_PATH_TOOLS,
}

/** BL-217: the rule names that apply to a tool (its own, plus Edit / Read for file tools; MCP tools also their server) */
export function ruleNamesFor(tool: string): string[] {
  const names = [tool, ...Object.entries(RULE_ALIASES).filter(([k, v]) => k !== tool && v.includes(tool)).map(([k]) => k)]
  const mcp = /^(mcp__[^_][^]*?)__/.exec(tool)
  if (mcp) names.push(mcp[1]!)
  return names
}

const SECRET_FILE = [
  '.env', '.env.*',
  '*.pem', '*.key', '*.p12', '*.pfx',
  'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.netrc', '.npmrc', '.pypirc', '.pgpass', '.git-credentials',
  'kubeconfig', '.kubeconfig',
  'token.json', 'auth.json', 'service-account*.json',
  '*credentials*', '*secret*', '*api-key*', '*apikey*',
]

export class PermissionEngine {
  private requested: PermissionMode = 'default'
  /**
   * SA-20: Full access counts only while its risk switch is on (the host's check, e.g. the consent file). Without
   * consent a Full access chat works like Auto; the chat keeps its setting, so confirming again brings it back.
   */
  fullAccessGate?: () => boolean
  /** the mode in force (Full access without consent reads as Auto) */
  get mode(): PermissionMode {
    if (this.requested !== 'fullAccess' || !this.fullAccessGate) return this.requested
    let ok = false
    try {
      ok = this.fullAccessGate()
    } catch {}
    return ok ? 'fullAccess' : 'auto'
  }
  set mode(m: PermissionMode) {
    this.requested = m
  }
  /** the mode the chat is set to, even when the risk switch holds Full access back */
  get requestedMode(): PermissionMode {
    return this.requested
  }
  readonly cwd: string
  private allow: Rule[]
  private ask: Rule[]
  private deny: Rule[]
  /** the rule strings in force (settings + "don't ask again" rules), for sub-agents */
  private raw: Required<PermissionRules>

  /**
   * BL-209: commands must be approved one by one (auto mode can't skip the question): the sandbox the user picked
   * can't start here, or this system has no OS sandbox at all (Windows), so commands run without one
   * (`execApprovalFor()`). The reason shown on the approval. An allow rule still answers it.
   */
  execApproval?: string

  /**
   * BL-213: the shell the Bash tool's commands run in, which decides how a command line is split into commands
   * and matched: bash (Linux, macOS, Git Bash on Windows) or Windows PowerShell (Windows without Git Bash).
   */
  readonly shell: CommandShell

  /**
   * BL-218: runs before every decision (evaluate / denyReason), e.g. a RulesFollower picking up a settings file
   * that was edited by hand. It must be cheap and may call setRules(); an error in it never blocks the check.
   */
  beforeCheck?: () => void

  private refresh() {
    try {
      this.beforeCheck?.()
    } catch {
      // keep the rules in force
    }
  }

  /** BL-MODE-2: reading outside the workspace asks first (assistant chats); off = reads anywhere are allowed */
  private confineReads: boolean
  /**
   * BL-355: the outbound gate (bots, assistant chats): a command or MCP tool that sends something out of this computer or
   * cannot be undone always asks, in every mode; rules and hooks can't approve it. Sub-agents copy this flag.
   */
  readonly outbound: boolean
  constructor(opts: { mode?: PermissionMode; rules?: PermissionRules; cwd: string; execApproval?: string; shell?: CommandShell; confineReads?: boolean; outbound?: boolean; fullAccessGate?: () => boolean }) {
    if (opts.fullAccessGate) this.fullAccessGate = opts.fullAccessGate
    this.confineReads = opts.confineReads === true
    this.outbound = opts.outbound === true
    this.mode = opts.mode ?? 'default'
    this.shell = opts.shell ?? currentShell().kind
    if (opts.execApproval) this.execApproval = opts.execApproval
    this.cwd = path.resolve(opts.cwd)
    this.allow = (opts.rules?.allow ?? []).map(parseRule)
    this.ask = (opts.rules?.ask ?? []).map(parseRule)
    this.deny = (opts.rules?.deny ?? []).map(parseRule)
    this.raw = { allow: [...(opts.rules?.allow ?? [])], ask: [...(opts.rules?.ask ?? [])], deny: [...(opts.rules?.deny ?? [])] }
  }

  /** a copy of the rules in force now, including session-added allow rules (sub-agents start from these) */
  rules(): PermissionRules {
    return { allow: [...this.raw.allow], ask: [...this.raw.ask], deny: [...this.raw.deny] }
  }

  /** Add a session-scoped allow rule ("don't ask again"). */
  addAllowRule(raw: string) {
    this.allow.push(parseRule(raw))
    this.raw.allow.push(raw)
  }

  /**
   * BL-216: replace every rule in force (the user edited the rules in the Permissions panel). Mode, shell and the
   * exec-approval reason stay; the next tool call is checked against the new rules, even mid-turn.
   */
  setRules(rules: PermissionRules) {
    const allow = [...(rules.allow ?? [])], ask = [...(rules.ask ?? [])], deny = [...(rules.deny ?? [])]
    const parsed = { allow: allow.map(parseRule), ask: ask.map(parseRule), deny: deny.map(parseRule) }
    this.allow = parsed.allow
    this.ask = parsed.ask
    this.deny = parsed.deny
    this.raw = { allow, ask, deny }
  }

  /** Suggest a rule that would allow this subject next time. */
  suggestRule(s: PermissionSubject): string {
    if (s.host) return `${s.tool}(domain:${s.host})`
    if (s.kind === 'exec' && s.command) {
      const subs = this.split(s.command) ?? [s.command]
      const first = subs.find((c) => !this.isWorkspaceCd(c)) ?? subs[0] ?? s.command
      if (this.shell !== 'bash') {
        // `& "C:\Program Files\nodejs\node.exe" build.js` → `Bash(C:\Program Files\nodejs\node.exe build.js*)`
        const { name, rest } = commandHead(first)
        return `${s.tool}(${[name, rest.trim().split(/\s+/)[0]].filter(Boolean).join(' ')}*)`
      }
      const words = first.split(/\s+/).slice(0, 2).join(' ')
      return `${s.tool}(${words}*)`
    }
    return s.tool
  }

  /**
   * The rule an "Always allow" button may save. Undefined when saving it would not let this same command
   * through: every real sub-command must match (a `cd` into the workspace and a plain output filter do not
   * count), and an ask or deny rule that would still decide the line means there is nothing safe to reuse.
   * The approval bar must not offer Always allow in that case — the button would approve only this once.
   */
  reusableRule(s: PermissionSubject): string | undefined {
    const raw = this.suggestRule(s)
    if (s.kind !== 'exec' || s.command === undefined) return raw
    if (this.split(s.command) === null) return undefined
    const now = this.rules()
    const trial = new PermissionEngine({ cwd: this.cwd, shell: this.shell, mode: 'default', rules: { allow: [...(now.allow ?? []), raw], ask: now.ask, deny: now.deny } })
    return trial.evaluate({ tool: s.tool, kind: 'exec', command: s.command }).decision === 'allow' ? raw : undefined
  }

  /** split a command line for this engine's shell (or another one: goal checks run in cmd.exe on Windows) */
  split(command: string, shell: CommandShell = this.shell): string[] | null {
    return splitShellCommand(command, shell, splitBashCommand)
  }

  evaluate(s: PermissionSubject): PermissionResult {
    this.refresh()
    const subs = s.kind === 'exec' && s.command !== undefined ? this.split(s.command) : undefined
    // deny and ask rules also see what `sh -c '…'`, `eval`, `xargs` and `find -exec` run; allow rules never do
    const seen = this.withInner(subs)

    // 1. deny rules always win
    const denied = this.find(this.deny, s, seen, 'any')
    if (denied) return { decision: 'deny', reason: `denied by rule ${denied.raw}` }
    // 1a. SA-16: no tool call may turn a risk switch on (every mode, Full access too)
    const risk = saRiskToolTouch(s)
    if (risk) return { decision: 'deny', reason: risk }

    // 1b. BL-full-access: true Codex-style Full access — after the confirm dialog, nothing else asks.
    // Only the user's own deny rules still block (including BashOutsideSandbox deny rules below).
    // Secrets, sudo, outbound, sensitive browser, ask rules, and workspace boundary all auto-allow.
    if (this.mode === 'fullAccess') {
      if (s.outsideSandbox !== undefined) {
        const r = this.outsideSandbox(s, subs)
        if (r.decision === 'deny') return r
      }
      return { decision: 'allow', reason: 'full access mode' }
    }

    // 2. plan mode is read-only (reading a web page is fine there, after asking)
    if (this.mode === 'plan' && s.host && s.kind === 'exec') {
      const ok = this.find(this.allow, s, subs, 'all')
      return ok ? { decision: 'allow', reason: `allowed by rule ${ok.raw}` } : { decision: 'ask', reason: `reads a web page on ${s.host}` }
    }
    if (this.mode === 'plan' && s.kind === 'edit') return { decision: 'deny', reason: 'plan mode is read-only' }

    // 2b. leaving the sandbox: asks unless a BashOutsideSandbox rule the user saved covers it (BL-280); modes and
    // hooks can't approve it, and a dangerous command always asks
    if (s.outsideSandbox !== undefined) return this.outsideSandbox(s, subs)

    // 2c. BL-098: paying, sending, signing in… on a real website: always ask
    if (s.sensitive) return { decision: 'ask', reason: `sensitive browser action (${s.sensitive.category}): ${s.sensitive.reason}`, safety: true }

    // 3. built-in safety checks: always ask
    const safety = this.safetyCheck(s, subs)
    if (safety) return { decision: 'ask', reason: safety, safety: true }

    // 3b. BL-355: sends something out / cannot be undone (bots and assistant chats): always ask, one call at a time
    if (this.outbound && this.mode !== 'plan') {
      const why = outboundCheck(s)
      if (why) return { decision: 'ask', reason: `dangerous command: ${why}`, safety: true }
    }

    // 4. ask rules
    const asked = this.find(this.ask, s, seen, 'any')
    if (asked) return { decision: 'ask', reason: `rule ${asked.raw} requires approval` }

    // 5. allow rules (for bash, every sub-command must be allowed)
    const allowed = this.find(this.allow, s, subs, 'all')
    if (allowed) return { decision: 'allow', reason: `allowed by rule ${allowed.raw}` }

    // 5b. BL-283b: a scheduled task runs the model by itself at set times (each run costs money) — setting one up or
    // changing it (and mutating built-in bot ops) is the user's call in Ask, Accept edits and Auto too (an allow rule can still approve it; read-only status stays allowed)

    // 6. mode default
    return this.modeDefault(s)
  }

  /**
   * Only step 1 (deny rules), for commands the harness runs without a prompt (goal check commands the user
   * wrote). Returns why the command is refused, or undefined. A command that can't be parsed is refused when a
   * command-pattern deny rule could apply to it, since its sub-commands can't be matched safely.
   */
  denyReason(s: PermissionSubject, o: { shell?: CommandShell } = {}): string | undefined {
    this.refresh()
    const shell = o.shell ?? this.shell
    const subs = s.kind === 'exec' && s.command !== undefined ? this.split(s.command, shell) : undefined
    const denied = this.find(this.deny, s, this.withInner(subs, shell), 'any', shell)
    if (denied) return `denied by rule ${denied.raw}`
    const risk = saRiskToolTouch(s)
    if (risk) return risk
    if (s.kind === 'exec' && subs === null) {
      const r = this.deny.find((r) => r.pattern !== undefined && (matchToolName(r.tool, s.tool) || (RULE_ALIASES[r.tool] ?? []).includes(s.tool)))
      if (r) return `could not be parsed to check deny rule ${r.raw}`
    }
    return undefined
  }

  /**
   * BL-213: why a shell command gets its decision, command by command (for `agent permissions check`): how the
   * line was split for this shell, the spellings rules were matched against, and the rule that matched each one.
   */
  explainCommand(command: string, tool = 'Bash'): CommandExplanation {
    const s: PermissionSubject = { tool, kind: 'exec', command }
    const subs = this.split(command)
    const result = this.evaluate(s)
    if (!subs) return { shell: this.shell, parsed: false, commands: [], result }
    let seenReal = false
    const commands = subs.map((c): CommandExplanation['commands'][number] => {
      const forms = this.shell === 'bash' ? [c] : commandForms(c, this.shell)
      const one = [c]
      const withInner = this.withInner(one)
      const markReal = () => {
        if (!this.isWorkspaceCd(c)) seenReal = true
      }
      const deny = this.find(this.deny, s, withInner, 'any')
      if (deny) {
        markReal()
        return { command: c, forms, rule: { list: 'deny', raw: deny.raw } }
      }
      const ask = this.find(this.ask, s, withInner, 'any')
      if (ask) {
        markReal()
        return { command: c, forms, rule: { list: 'ask', raw: ask.raw } }
      }
      if (this.isWorkspaceCd(c)) return { command: c, forms, workspaceCd: true }
      if (this.shell === 'bash' && seenReal && isSafeFilter(c)) return { command: c, forms, safeFilter: true }
      seenReal = true
      const allow = this.find(this.allow, s, one, 'all')
      return { command: c, forms, ...(allow ? { rule: { list: 'allow' as const, raw: allow.raw } } : {}) }
    })
    return { shell: this.shell, parsed: true, commands, result }
  }

  /**
   * BL-217: what would happen if the agent made this tool call (nothing is run): a file tool with a path
   * (`Edit`, `Write`, `Read`, `Grep`…), `WebFetch` with an address or site, an MCP tool, or another tool by name.
   * Shell commands go to explainCommand. Throws when a file tool has no path or WebFetch no readable site.
   */
  explainCall(tool: string, target?: string): CommandExplanation {
    const t = callTool(tool)
    if (t.tool === 'Bash') {
      if (!target?.trim()) throw new Error('Bash needs a command, e.g. Bash(npm test)')
      return this.explainCommand(target.trim())
    }
    const s: PermissionSubject = { tool: t.tool, kind: t.kind, paths: [] }
    const call: CallExplanation = { tool: t.tool, kind: t.kind, known: t.known, ruleNames: ruleNamesFor(t.tool), suggest: t.tool }
    const given = target?.trim()
    if (t.target === 'path') {
      if (!given && !t.optional) throw new Error(`${t.tool} needs a file path, e.g. ${t.tool}(src/app.ts)`)
      const raw = given || '.'
      const abs = path.resolve(this.cwd, raw === '~' ? os.homedir() : raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw)
      s.paths = [abs]
      const inside = this.inside(abs)
      const rel = path.relative(this.cwd, abs).split(path.sep).join('/')
      Object.assign(call, { path: abs, relPath: inside ? rel || '.' : abs, ...(inside ? {} : { outside: true }) })
      const name = t.kind === 'edit' ? 'Edit' : 'Read'
      call.suggest = `${name}(${inside ? rel || '**' : abs})`
    } else if (t.target === 'site') {
      const host = given ? siteOf(given) : undefined
      if (!host) throw new Error(`${t.tool} needs a web address, e.g. ${t.tool}(https://example.com/page)`)
      s.host = host
      call.host = host
      call.suggest = `${t.tool}(domain:${host})`
    }
    const deny = this.find(this.deny, s, undefined, 'any')
    const ask = deny ? undefined : this.find(this.ask, s, undefined, 'any')
    const allow = deny || ask ? undefined : this.find(this.allow, s, undefined, 'all')
    const hit = deny ? { list: 'deny' as const, raw: deny.raw } : ask ? { list: 'ask' as const, raw: ask.raw } : allow ? { list: 'allow' as const, raw: allow.raw } : undefined
    if (hit) call.rule = hit
    return { shell: this.shell, parsed: true, commands: [], result: this.evaluate(s), call }
  }

  /**
   * BL-280: a command that asks to leave the sandbox. Allowed only when every command of the line is covered by a
   * `BashOutsideSandbox(...)` allow rule (plain output filters and `cd` into the workspace aside), nothing in it is
   * dangerous (looked at as a whole, so `ssh host 'sudo …'` counts) and no ask rule matches. Otherwise it asks, and
   * says which rule "always" would save when one is safe to offer.
   */
  private outsideSandbox(s: PermissionSubject, subs: string[] | null | undefined): PermissionResult {
    const reason = `runs outside the sandbox: ${s.outsideSandbox!.trim().slice(0, 200) || 'no reason given'}`
    const once: PermissionResult = { decision: 'ask', reason, safety: true }
    if (s.kind !== 'exec' || s.command === undefined || this.shell !== 'bash') return once
    const danger = dangerAnywhere(s.command) ?? this.safetyCheck({ ...s, outsideSandbox: undefined }, subs)
    if (danger) return { ...once, reason: `${reason} (${danger})` }
    const stripped = stripQuotedHeredocs(s.command)
    const parts = stripped === null ? null : this.split(stripped)
    if (!parts?.length) return once
    const outside = this.deny.find((r) => r.tool === OUTSIDE_SANDBOX_RULE && (r.pattern === undefined || parts.some((c) => outsideMatches(r.pattern!, c, matchCommand) || matchCommand(r.pattern!, c))))
    if (outside) return { decision: 'deny', reason: `denied by rule ${outside.raw}` }
    if (this.find(this.ask, s, parts, 'any')) return once
    const needed = parts.filter((c) => !this.isWorkspaceCd(c)).filter((c, i) => i === 0 || !isSafeFilter(c))
    if (!needed.length) return once
    if (this.mode !== 'plan') {
      const rules = this.allow.filter((r) => r.tool === OUTSIDE_SANDBOX_RULE)
      let last: Rule | undefined
      for (const c of needed) {
        last = rules.find((r) => r.pattern === undefined || outsideMatches(r.pattern, c, matchCommand))
        if (!last) break
      }
      if (last) return { decision: 'allow', reason: `${reason}; allowed by rule ${last.raw}` }
    }
    const offer = ruleFor(needed[0]!)
    const pattern = offer ? parseRule(offer).pattern : undefined
    return pattern && needed.every((c) => outsideMatches(pattern, c, matchCommand)) ? { ...once, alwaysRule: offer! } : once
  }

  private modeDefault(s: PermissionSubject): PermissionResult {
    if (s.kind === 'read') {
      const away = this.confineReads && this.mode !== 'auto' && this.mode !== 'fullAccess' && !s.host ? (s.paths ?? []).find((p) => !this.inside(p)) : undefined
      return away ? { decision: 'ask', reason: `reads outside the assistant's folder (${away})` } : { decision: 'allow', reason: 'read-only tool' }
    }
    switch (this.mode) {
      case 'fullAccess':
        // Reached only if evaluate skipped the early return; same outcome.
        return { decision: 'allow', reason: 'full access mode' }
      case 'auto':
        if (this.execApproval && s.kind === 'exec' && s.command !== undefined) return { decision: 'ask', reason: this.execApproval }
        return { decision: 'allow', reason: 'auto mode' }
      case 'acceptEdits':
        if (s.host) return { decision: 'ask', reason: `reads a web page on ${s.host}` }
        return s.kind === 'edit'
          ? { decision: 'allow', reason: 'acceptEdits mode' }
          : { decision: 'ask', reason: 'commands require approval in acceptEdits mode' }
      case 'plan':
        return { decision: 'deny', reason: 'plan mode is read-only' }
      default:
        if (s.host) return { decision: 'ask', reason: `reads a web page on ${s.host}` }
        return { decision: 'ask', reason: `${s.kind === 'edit' ? 'file edits' : 'commands'} require approval` }
    }
  }

  private safetyCheck(s: PermissionSubject, subs: string[] | null | undefined): string | null {
    for (const p of s.paths ?? []) {
      // BL-full-access: Full access (Codex-like) skips the workspace-boundary ask; Auto still asks.
      if (s.kind === 'edit' && !this.inside(p) && this.mode !== 'fullAccess') return `writes outside the workspace (${p})`
      if (isSecretFile(p)) return `accesses a possible secret file (${path.basename(p)})`
    }
    if (s.kind === 'exec' && s.command !== undefined) {
      if (subs === null) return 'command could not be parsed safely'
      if (this.shell !== 'bash') return windowsSafetyCheck(subs ?? [], s.command, this.shell)
      // sudo, rm -r, force push, a download run as a script, a write outside the workspace… also behind `env` /
      // `command` / `VAR=1`, inside `sh -c '…'` and after `xargs` (bash-danger.ts)
      return bashSafety(s.command, subs ?? [], { workspace: this.cwd, ...(s.cwd ? { start: s.cwd } : {}), local: true, split: (script) => this.split(script, 'bash') })
    }
    return null
  }

  /** the commands rules are matched against, plus the ones they run through `sh -c`, `eval`, `xargs`, `find -exec` (bash only) */
  private withInner(subs: string[] | null | undefined, shell: CommandShell = this.shell): string[] | null | undefined {
    if (!subs?.length || shell !== 'bash') return subs
    const inner = innerCommands(subs, (script) => this.split(script, 'bash'))
    return inner.length ? [...subs, ...inner] : subs
  }

  /** `cd <dir>` into the workspace is harmless: it doesn't need its own allow rule. */
  isWorkspaceCd(c: string, shell: CommandShell = this.shell): boolean {
    if (shell !== 'bash') {
      const dir = windowsCdTarget(c, shell)
      if (!dir || dir.includes('$') || dir.includes('%') || dir.startsWith('~')) return false
      return this.inside(path.resolve(this.cwd, dir))
    }
    const m = /^cd(?:\s+(?:"([^"]*)"|'([^']*)'|(\S+)))?\s*$/.exec(c.trim())
    if (!m) return false
    const dir = m[1] ?? m[2] ?? m[3]
    if (!dir || dir.includes('$') || dir.startsWith('~')) return false
    return this.inside(path.resolve(this.cwd, dir))
  }

  private inside(p: string) {
    const rel = path.relative(this.cwd, p)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  }

  private find(rules: Rule[], s: PermissionSubject, subs: string[] | null | undefined, mode: 'any' | 'all', shell: CommandShell = this.shell): Rule | undefined {
    const applicable = rules.filter((r) => matchToolName(r.tool, s.tool) || (RULE_ALIASES[r.tool] ?? []).includes(s.tool))
    if (!applicable.length) return undefined
    const whole = applicable.find((r) => r.pattern === undefined)
    if (whole) return whole
    if (s.host !== undefined) return applicable.find((r) => matchHost(r.pattern!, s.host!))
    if (s.kind === 'exec') {
      if (!subs || subs.length === 0) return undefined
      // BL-213: PowerShell/cmd command names are case-insensitive and have aliases; deny/ask rules also see the
      // program's base name, allow rules only spellings that run the same program
      const hits = (r: Rule, c: string, narrow: boolean) =>
        shell === 'bash' ? (narrow ? [c] : bashRuleForms(c)).some((f) => matchCommand(r.pattern!, f)) : commandForms(c, shell, { narrow }).some((f) => matchCommand(r.pattern!, f, { ignoreCase: true })) // SA-64: deny / ask also see /usr/bin/gh as gh
      if (mode === 'any') {
        for (const c of subs) {
          const r = applicable.find((r) => hits(r, c, false))
          if (r) return r
        }
        return undefined
      }
      let last: Rule | undefined
      // a plain output filter (head, tail, wc, …) after a real command reads that command's output; it does not need its own allow rule
      const needed = subs.filter((c) => !this.isWorkspaceCd(c, shell)).filter((c, i) => shell !== 'bash' || i === 0 || !isSafeFilter(c))
      if (!needed.length) return undefined
      for (const c of needed) {
        last = applicable.find((r) => hits(r, c, true))
        if (!last) return undefined
      }
      return last
    }
    const paths = s.paths ?? []
    if (!paths.length) return undefined
    if (mode === 'any') return applicable.find((r) => paths.some((p) => matchPath(r.pattern!, p, this.cwd)))
    return applicable.find((r) => paths.every((p) => matchPath(r.pattern!, p, this.cwd)))
  }
}

/** `domain:example.com` matches example.com and its subdomains; `domain:*.example.com` only subdomains; plain `example.com` too */
export function matchHost(pattern: string, host: string): boolean {
  const p = pattern.replace(/^domain:/i, '').trim().toLowerCase().replace(/^www\./, '')
  const h = host.toLowerCase().replace(/^www\./, '')
  if (!p) return false
  if (p === '*') return true
  if (p.startsWith('*.')) return h.endsWith(p.slice(1))
  return h === p || h.endsWith(`.${p}`)
}

export function isSecretFile(p: string): boolean {
  const base = path.basename(p).toLowerCase()
  return SECRET_RE.some((re) => re.test(base))
}

/** compiled once: this runs for every file in a repo listing (20k+ calls) */
const SECRET_RE = SECRET_FILE.map((g) => new RegExp('^' + g.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'))
