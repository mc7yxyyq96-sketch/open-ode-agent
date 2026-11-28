// BL-214: pure helpers for the Permissions panel's Rules view — the rules in force for this chat and the
// "Test a command" box (what the agent would do with a command line, sub-command by sub-command; nothing is run).
import type { PermissionCheckResponse, PermissionRuleChangeBody, PermissionRuleEntry, PermissionRuleSource, PermissionRulesResponse, ServerEvent } from '@ode/server'
import type { CommandShell } from '@ode/core'
import { modeLabel } from '@ode/client'
import { t } from '../i18n'
import { permReason } from './transcript-text'

export type RuleList = PermissionRuleEntry['list']
export type CheckTone = 'ok' | 'warn' | 'err' | 'muted'
export type CheckCommand = PermissionCheckResponse['explanation']['commands'][number]
export type CheckCall = NonNullable<PermissionCheckResponse['explanation']['call']>

export const RULE_LISTS: RuleList[] = ['deny', 'ask', 'allow']
export const SHELLS: CommandShell[] = ['bash', 'powershell', 'cmd']

/** Rules grouped deny → ask → allow (the order the engine checks them), keeping each list's own order. */
export function groupRules(rules: PermissionRuleEntry[]): Record<RuleList, PermissionRuleEntry[]> {
  const g: Record<RuleList, PermissionRuleEntry[]> = { deny: [], ask: [], allow: [] }
  for (const r of rules) g[r.list].push(r)
  return g
}

export function listTitle(l: RuleList): string {
  if (l === 'deny') return t('Never run')
  if (l === 'ask') return t('Always ask')
  return t('Run without asking')
}

export function listHint(l: RuleList): string {
  if (l === 'deny') return t('Deny rules win over everything, even auto mode.')
  if (l === 'ask') return t('Asks every time, even when an allow rule matches.')
  return t('Every part of a command line must be allowed.')
}

export function sourceLabel(s: PermissionRuleSource): string {
  switch (s) {
    case 'user':
      return t('Your settings')
    case 'project':
      return t('Project')
    case 'local':
      return t('Project · local')
    default:
      return t('This chat')
  }
}

export function sourceTitle(s: PermissionRuleSource): string {
  switch (s) {
    case 'user':
      return t('From ~/.ode/settings.json (every project)')
    case 'project':
      return t('From .ode/settings.json in this project')
    case 'local':
      return t('From .ode/settings.local.json in this project (not shared)')
    default:
      return t('You answered "Allow always" in this chat; it ends with the chat')
  }
}

export function shellName(s: CommandShell): string {
  return s === 'powershell' ? 'Windows PowerShell' : s === 'cmd' ? 'cmd.exe' : 'bash'
}

/** The verdict banner for a checked command. */
export function verdict(r: PermissionCheckResponse['explanation']['result']): { tone: CheckTone; label: string; reason: string } {
  const reason = permReason(r.reason)
  if (r.decision === 'allow') return { tone: 'ok', label: t('Runs without asking'), reason }
  if (r.decision === 'deny') return { tone: 'err', label: t('Refused'), reason }
  return { tone: 'warn', label: t('Asks you first'), reason }
}

/** One sub-command's line: which rule matched it (or why none was needed). */
export function commandStatus(c: CheckCommand): { tone: CheckTone; label: string; rule?: string } {
  if (c.rule?.list === 'deny') return { tone: 'err', label: t('Denied by'), rule: c.rule.raw }
  if (c.rule?.list === 'ask') return { tone: 'warn', label: t('Asks:'), rule: c.rule.raw }
  if (c.rule?.list === 'allow') return { tone: 'ok', label: t('Allowed by'), rule: c.rule.raw }
  if (c.workspaceCd) return { tone: 'ok', label: t('cd inside the project, no rule needed') }
  if (c.safeFilter) return { tone: 'ok', label: t('output filter, no rule needed') }
  return { tone: 'muted', label: t('No rule matches') }
}

/** Other spellings the rules were matched against (PowerShell aliases, cmdlet names), at most 3. */
export function otherForms(c: CheckCommand): string[] {
  return c.forms.filter((f) => f !== c.command).slice(0, 3)
}

/** A short line under the verdict when it comes from the mode or a safety check rather than a rule. */
export function verdictNote(x: PermissionCheckResponse): string | undefined {
  const r = x.explanation.result
  if (r.safety) return t('Built-in safety check: rules and auto mode can’t skip it.')
  if (!x.explanation.parsed) return t('Couldn’t split this into commands for {shell}, so the agent would ask you.', { shell: shellName(x.explanation.shell) })
  const anyRule = x.explanation.commands.some((c) => c.rule) || !!x.explanation.call?.rule
  if (!anyRule && r.decision !== 'deny') return t('No rule decided this, so the mode did ({mode}).', { mode: t(modeLabel(x.mode)) })
  if (r.decision === 'ask' && x.explanation.commands.some((c) => !c.rule && !c.workspaceCd && !c.safeFilter) && x.explanation.commands.some((c) => c.rule?.list === 'allow'))
    return t('Some parts have no allow rule, so the whole line asks.')
  return undefined
}

/**
 * Something to try a rule with in the test box: `Bash(git push*)` → `git push`; BL-217: also file, web and MCP
 * rules — `Edit(src/**)` → `Edit(src/file)`, `Read(.env*)` → `Read(.env)`, `WebFetch(domain:docs.rs)` →
 * `https://docs.rs/`, `mcp__github__create_issue` → itself. Rules that cover a whole tool or server have no sample.
 */
export function sampleCommand(rule: string): string | undefined {
  const r = rule.trim()
  const m = /^([A-Za-z_][\w-]*)\((.*)\)$/s.exec(r)
  if (!m) return /^mcp__[^_*]+(?:_[^_*]+)*__[^*]+$/.test(r) ? r : undefined
  const tool = m[1]!
  const pat = m[2]!.trim()
  if (tool === 'Bash') {
    const s = pat.replace(/:\*$/, '').replace(/\*+$/, '').trim()
    return s || undefined
  }
  if (tool === 'WebFetch' && pat.startsWith('domain:')) {
    const host = pat.slice(7).trim().replace(/^\*\./, 'www.')
    return host && !host.includes('*') ? `https://${host}/` : undefined
  }
  if (!pat || pat.startsWith('domain:') || /^mcp__/.test(tool)) return undefined
  let p = pat.replace(/(^|\/)\*\*\/?$/, '$1file').replace(/\*\*\//g, '').replace(/\*+$/, '').replace(/\*/g, 'x')
  if (!p || p.endsWith('/')) p += 'file'
  return `${tool}(${p})`
}

/** BL-217: what a checked tool call would touch, for the line under the verdict. */
export function callWhat(c: CheckCall): { icon: 'edit' | 'read' | 'web' | 'mcp' | 'tool'; text: string; target?: string } {
  if (c.path) return { icon: c.kind === 'edit' ? 'edit' : 'read', text: c.kind === 'edit' ? t('changes') : t('reads'), target: c.relPath ?? c.path }
  if (c.host) return { icon: 'web', text: t('reads a web page on'), target: c.host }
  if (c.tool.startsWith('mcp__')) return { icon: 'mcp', text: t('an MCP tool') }
  if (!c.known) return { icon: 'tool', text: t('not a tool Ode Agent knows; checked by its name') }
  return { icon: c.kind === 'edit' ? 'edit' : 'read', text: c.kind === 'edit' ? t('changes things') : t('only reads') }
}

/** The server's "X needs a file path / web address / command" errors, in the UI language. */
export function checkErrorText(msg: string): string {
  let m = /^(\S+) needs a file path, e\.g\. (.+)$/.exec(msg)
  if (m) return t('{tool} needs a file path, e.g. {example}', { tool: m[1]!, example: m[2]! })
  m = /^(\S+) needs a web address, e\.g\. (.+)$/.exec(msg)
  if (m) return t('{tool} needs a web address, e.g. {example}', { tool: m[1]!, example: m[2]! })
  m = /^Bash needs a command, e\.g\. (.+)$/.exec(msg)
  if (m) return t('Bash needs a command, e.g. {example}', { example: m[1]! })
  return msg
}

/** The rule names that can match this call, written the way rules are (`Write(…) · Edit(…)`). */
export function callRuleNames(c: CheckCall): string {
  const args = !!(c.path || c.host)
  return c.ruleNames.map((n) => (args && !n.startsWith('mcp__') ? `${n}(…)` : n)).join(' · ')
}

/** Rule counts for the view switch (e.g. "Rules 5"). */
export function ruleCount(r: PermissionRulesResponse | undefined): number {
  return r?.rules.length ?? 0
}

// ---- BL-216: add / edit / remove rules from the panel ----

export type RuleHome = 'local' | 'project' | 'user' | 'session'
/** where a new rule can be saved, the default (only on this computer, only this project) first */
export const RULE_HOMES: RuleHome[] = ['local', 'project', 'user', 'session']

export function homeLabel(h: RuleHome): string {
  if (h === 'local') return t('This project, only on this computer')
  if (h === 'project') return t('This project, shared with the repo')
  if (h === 'user') return t('Every project (your settings)')
  return t('This chat only (until it closes)')
}

/** Can this rule be changed from the panel? */
export function editable(s: PermissionRuleSource): s is RuleHome {
  return s === 'user' || s === 'project' || s === 'local' || s === 'session'
}

/**
 * Why a rule can't be saved, checked as you type (mirrors the server's ruleProblem): `Tool` or `Tool(pattern)`,
 * one line, at most 500 characters, no empty brackets.
 */
export function ruleInputProblem(raw: string): string | undefined {
  const r = raw.trim()
  if (!r) return t('Write a rule, e.g. Bash(npm test*)')
  if (r.length > 500) return t('Rules can be at most 500 characters.')
  if (/[\r\n]/.test(r)) return t('A rule fits on one line.')
  if (!/^([A-Za-z_*][\w*-]*)\s*(?:\((.*)\))?$/s.test(r)) return t('A rule looks like Tool or Tool(pattern), e.g. Bash(npm test*) or Edit(src/**).')
  if (/^[\w*-]+\s*\(\s*\)$/.test(r)) return t('The brackets are empty: add a pattern, or leave them out to cover the whole tool.')
  return undefined
}

/** What a rule covers, in words, for the line under the rule box. */
export function ruleMeaning(raw: string): string | undefined {
  const r = raw.trim()
  if (ruleInputProblem(r)) return undefined
  const m = /^([A-Za-z_*][\w*-]*)\s*(?:\((.*)\))?$/s.exec(r)!
  const tool = m[1]!
  const pat = m[2]?.trim()
  if (!pat && tool === 'BashOutsideSandbox') return t('Every command outside the sandbox (dangerous ones still ask)')
  if (!pat) return /^mcp__/.test(tool) ? t('Every tool of {server}', { server: tool.replace(/^mcp__/, '').split('__')[0]! }) : t('Every {tool} call', { tool })
  if (tool === 'BashOutsideSandbox') {
    // BL-280: commands allowed to run outside the sandbox without asking (dangerous ones still ask)
    const p = pat.replace(/:\*$/, '*')
    if (p === '*') return t('Every command outside the sandbox (dangerous ones still ask)')
    if (p.endsWith('*') && !p.slice(0, -1).includes('*')) return t('Outside the sandbox without asking: commands that start with “{cmd}”', { cmd: p.slice(0, -1).trimEnd() })
    return t('Outside the sandbox without asking: commands matching “{cmd}”', { cmd: p })
  }
  if (tool === 'Bash') {
    const p = pat.replace(/:\*$/, '*')
    if (p === '*') return t('Every command')
    if (p.endsWith('*') && !p.slice(0, -1).includes('*')) return t('Commands that start with “{cmd}”', { cmd: p.slice(0, -1).trimEnd() })
    if (!p.includes('*')) return t('Only the exact command “{cmd}”', { cmd: p })
    return t('Commands matching “{cmd}” (* = anything)', { cmd: p })
  }
  if (pat.startsWith('domain:')) return t('Web pages on {host}', { host: pat.slice(7) })
  if (['Edit', 'Write', 'Read', 'MultiEdit', 'NotebookEdit'].includes(tool)) return t('{tool} on files matching {glob}', { tool, glob: pat })
  return undefined
}

/** A rule for a command that no rule matched yet: its first two words, then anything (`npm run build` → `Bash(npm run*)`). */
export function suggestRuleFor(command: string): string {
  const words = command.trim().split(/\s+/).slice(0, 2).join(' ')
  return `Bash(${words}*)`
}

/** The undo for a change: put back what was removed, take out what was added. */
export function undoChange(c: PermissionRuleChangeBody): PermissionRuleChangeBody {
  return { ...(c.add ? { remove: c.add } : {}), ...(c.remove ? { add: c.remove } : {}) }
}

/** A short line about a finished change, for the bar with Undo. */
export function changeSummary(c: PermissionRuleChangeBody): string {
  if (c.add && c.remove) {
    if (c.add.rule === c.remove.rule) return t('Moved {rule} to {where}', { rule: c.add.rule, where: c.add.list === c.remove.list ? sourceLabel(c.add.source) : listTitle(c.add.list) })
    return t('Changed {old} to {rule}', { old: c.remove.rule, rule: c.add.rule })
  }
  if (c.add) return t('Added {rule} to {list}', { rule: c.add.rule, list: listTitle(c.add.list) })
  return t('Removed {rule} from {list}', { rule: c.remove!.rule, list: listTitle(c.remove!.list) })
}

// ---- BL-218: settings files edited outside the panel ----

/** a `permissions.rules` event: rules in an open chat's settings files changed (or broke) outside the panel */
export type OutsideRulesEvent = Extract<ServerEvent, { type: 'permissions.rules' }>
type RuleFileSource = 'user' | 'project' | 'local'

/** how a rules file is shown (relative to the project; the user's under ~) */
export function ruleFileLabel(source: RuleFileSource | undefined, file?: string): string {
  if (source === 'user') return '~/.ode/settings.json'
  if (source === 'project') return '.ode/settings.json'
  if (source === 'local') return '.ode/settings.local.json'
  return file ?? ''
}

/** "Rules updated from .ode/settings.json: 1 added, 1 removed" (undefined: nothing to say) */
export function outsideSummary(e: OutsideRulesEvent): string | undefined {
  const files = e.files.map((f) => ruleFileLabel(f.source, f.path))
  const where = files.length ? files.join(', ') : t('a settings file')
  if (!e.changed) return e.error ? undefined : t('{file} is readable again. The rules didn’t change.', { file: where })
  const parts: string[] = []
  if (e.added.length) parts.push(t('{n} added', { n: e.added.length }))
  if (e.removed.length) parts.push(t('{n} removed', { n: e.removed.length }))
  return t('Rules updated from {file}: {what}', { file: where, what: parts.join(', ') || t('reordered') })
}

/** the banner for a settings file whose rules can't be used */
export function rulesErrorText(e: { file: string; message: string; source?: RuleFileSource; kept?: boolean }): { title: string; detail: string; after: string } {
  return {
    title: t('{file} has a problem', { file: ruleFileLabel(e.source, e.file) }),
    detail: e.message,
    after: e.kept ? t('This chat keeps using the rules it had before. Fix the file and the new rules apply at once.') : t('Fix the file; its rules apply as soon as it reads cleanly.'),
  }
}

/** keys of the rules an outside edit just added, to highlight them */
export const ruleKey = (r: { list: string; rule: string }) => `${r.list}\u0000${r.rule}`
