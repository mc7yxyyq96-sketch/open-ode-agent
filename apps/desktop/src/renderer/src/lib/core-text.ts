/**
 * text that @ode/core writes for the model (sub-agent briefs and report footers, tool
 * results) and error messages the local server returns are English on purpose: the model and the CLI read
 * them. The desktop shows them in the UI language by matching the known shapes and re-filling the pieces
 * (ids, paths, numbers, the model's own words). English is returned untouched, and anything unknown passes
 * through, so a new core message never disappears.
 */
import { getLocale, t as tr } from '../i18n'
import { localDuration } from './duration'
import { experienceErrorText } from './propose-tool'
import { FS_ERROR_LINES } from './core-text-fs'
import { MAIL_ERROR_LINES } from './core-text-mail'
import { MODEL_ERROR_LINES } from './core-text-model'

const zh = () => getLocale() === 'zh-CN'
type Rule = [RegExp, (m: RegExpMatchArray) => string]
const apply = (rules: Rule[], s: string): string | undefined => {
  for (const [re, fill] of rules) {
    const m = s.match(re)
    if (m) return fill(m)
  }
  return undefined
}

/** Built-in role names as core writes them ("explore") → the UI's role word; other roles show as written. */
export type RoleLabel = (role: string) => string
export const ROLE_WORD: Record<string, string> = { explore: 'Explore', review: 'Review', research: 'Research', test: 'Test', build: 'Build', map: 'Map', trace: 'Trace', reverse: 'Reverse', analyst: 'Analyst', challenger: 'Challenger', verifier: 'Verifier' }
const defaultRole: RoleLabel = (r) => (ROLE_WORD[r] ? tr(ROLE_WORD[r]!) : r)
const STATUS_WORD: Record<string, string> = { done: 'Done', failed: 'Failed', interrupted: 'Stopped' }

/** core loop.ts footer: "[explore agent · done · 1 tool call · 1.5k tokens · 1.7s · session <uuid>]" */
export const FOOTER_RE = /^\[(\S+) agent · (done|failed|interrupted) · (\d+) tool calls? · ([\d.]+k) tokens · ([\d.]+s) · session (\S+)\]$/

function footerLine(m: RegExpMatchArray, role: RoleLabel): string {
  const [, r, status, calls, tok, secs, id] = m
  return `[${tr('{role} agent', { role: role(r!) })} · ${tr(STATUS_WORD[status!]!)} · ${tr('{n} tool calls', { n: calls! })} · ${tr('{n} tokens', { n: tok! })} · ${localDuration(secs!)} · ${tr('session {id}', { id: id!.slice(0, 8) })}]`
}

const REPORT_LINES: Rule[] = [
  [/^\(The user stopped this sub-agent before it finished; its work may be incomplete\. Carry on without it or ask the user\.\)$/, () => tr('You stopped this task early. Its work may be incomplete.')],
  [/^Retry stopped\.$/, () => tr('Retry stopped.')],
  [/^\(The sub-agent hit its step limit; this report may be incomplete\.\)$/, () => tr('(The sub-agent hit its step limit; this report may be incomplete.)')],
  [/^\(The sub-agent was stopped for repeating the same tool call; this report may be incomplete\.\)$/, () => tr('(The sub-agent was stopped for repeating the same tool call; this report may be incomplete.)')],
  [/^Interrupted by the user\.$/, () => tr('Interrupted by the user.')],
  [/^Interrupted by the user before the task started\.$/, () => tr('Interrupted by the user before the task started.')],
  [/^The sub-agent finished without a report\.$/, () => tr('The sub-agent finished without a report.')],
  [/^The sub-agent failed: (.+)$/, (m) => tr('The sub-agent failed: {error}', { error: serverError(m[1]!) })],
]

/** A sub-agent report (the Task result): footer line and core's notes in the UI language; the model's text stays. */
export function localizeReport(text: string, role: RoleLabel = defaultRole): string {
  if (!zh() || !text) return text
  return text
    .split('\n')
    .map((line) => {
      const m = line.match(FOOTER_RE)
      if (m) return footerLine(m, role)
      return apply(REPORT_LINES, line) ?? line
    })
    .join('\n')
}

const DEP_HEAD_RE = /^### (\S+) \((\S+?)(?: · (.+))?\)$/
/** A child's brief (core agents/plan.ts planBrief): section headings, dependency titles, clip notes, footers. */
export function localizeBrief(text: string, role: RoleLabel = defaultRole): string {
  if (!zh() || !text) return text
  return text
    .split('\n')
    .map((line) => {
      if (line === '## Results of the tasks this one depends on') return `## ${tr('Results of the tasks this one depends on')}`
      if (line === '## Acceptance criteria') return `## ${tr('Acceptance criteria')}`
      if (line === 'End your report with an "Acceptance" section that marks each criterion met or not met, with the evidence.')
        return tr('End your report with an “Acceptance” section that marks each criterion met or not met, with the evidence.')
      if (line === 'End your report with an "Acceptance" section. For each criterion, write one line exactly as "- <original criterion>: met" or "- <original criterion>: not met". Put supporting evidence on a separate line.') return tr('End your report with an "Acceptance" section. For each criterion, write one line exactly as "- <original criterion>: met" or "- <original criterion>: not met". Put supporting evidence on a separate line.')
      let m = line.match(DEP_HEAD_RE)
      if (m) return `### ${m[1]}（${role(m[2]!)}${m[3] ? ` · ${m[3]}` : ''}）`
      m = line.match(/^…\((\d+) more characters in that task's report\)$/)
      if (m) return tr('…({n} more characters in that task’s report)', { n: m[1]! })
      m = line.match(FOOTER_RE)
      if (m) return footerLine(m, role)
      return apply(REPORT_LINES, line) ?? line
    })
    .join('\n')
}

/** A skipped plan task (core loop.ts, after "Skipped: "): `"a" failed, "b" was skipped, so this task did not run. Fix or re-run it first.` */
export function localizeSkipped(text: string): string {
  const body = text.replace(/^Skipped: /, '')
  if (!zh()) return body
  const m = body.match(/^(.+), so this task did not run\. Fix or re-run (it|them) first\.$/)
  if (!m) return body
  const parts = [...m[1]!.matchAll(/"([^"]+)" (failed|was skipped|was interrupted)/g)]
  if (!parts.length) return body
  const why = parts.map((p) => tr(p[2] === 'failed' ? '“{id}” failed' : p[2] === 'was skipped' ? '“{id}” was skipped' : '“{id}” was interrupted', { id: p[1]! })).join(tr(', '))
  return tr(m[2] === 'it' ? '{why}, so this task did not run. Fix or re-run it first.' : '{why}, so this task did not run. Fix or re-run them first.', { why })
}

const TOOL_FIRST_LINE: Rule[] = [
  [/^Wrote (\d+) lines? to (.+)$/, (m) => tr('Wrote {n} lines to {path}', { n: m[1]!, path: m[2]! })],
  [/^File (.+) already exists\. Read it before overwriting\.$/, (m) => tr('File {path} already exists. Read it before overwriting.', { path: m[1]! })],
  [/^Read (.+) before editing it\.$/, (m) => tr('Read {path} before editing it.', { path: m[1]! })],
  [/^File not found: (.+)$/, (m) => tr('File not found: {path}', { path: m[1]! })],
  [/^old_string and new_string are identical\.$/, () => tr('old_string and new_string are identical.')],
  [/^old_string not found in (.+)\.$/, (m) => tr('old_string not found in {path}.', { path: m[1]! })],
  [/^old_string occurs (\d+) times in (.+)\. Add more context to make it unique, or set replace_all\.$/, (m) => tr('old_string occurs {n} times in {path}. Add more context to make it unique, or set replace_all.', { n: m[1]!, path: m[2]! })],
  [/^(.+) is a directory\. Use Glob to list files\.$/, (m) => tr('{path} is a directory. Use Glob to list files.', { path: m[1]! })],
  [/^No matches found$/, () => tr('No matches found')],
  [/^No files found$/, () => tr('No files found')],
  [/^Failed to start: (.+)$/, (m) => tr('Failed to start: {error}', { error: m[1]! })],
  [/^The user denied this tool call\. Do not retry it unchanged\.$/, () => tr('You denied this tool call.')],
  [/^The user denied this tool call and said: "([\s\S]*)"$/, (m) => tr('You denied this tool call and said: “{message}”', { message: m[1]! })],
  [/^Background jobs are not available in this session(?:; run the command without run_in_background)?\.$/, () => tr('Background jobs are not available in this session.')],
]

// core background-job words (tools/background.ts describeJob): "running for 2m 5s", "exited 0 after 3s"…
const JOB_SRC = '(running for|killed after|exited (-?\\d+) after|ended by (\\S+) after) ((?:\\d+m )?\\d+s)|failed to start'
const JOB_RE = new RegExp(`^(?:${JOB_SRC})$`)
/** describeJob's text in the UI language ("已运行 1 秒", "3 秒后退出（退出码 0）"); unknown text as is. */
export function localizeJob(s: string): string {
  if (!zh()) return s
  const m = s.match(JOB_RE)
  if (!m) return s
  if (!m[1]) return tr('failed to start')
  const dur = localDuration(m[4]!)
  if (m[1] === 'running for') return tr('running for {duration}', { duration: dur })
  if (m[1] === 'killed after') return tr('stopped after {duration}', { duration: dur })
  if (m[2] !== undefined) return tr('exited {code} after {duration}', { code: m[2], duration: dur })
  return tr('ended by {signal} after {duration}', { signal: m[3]!, duration: dur })
}
const plainJob = JOB_SRC.replace(/\((?!\?:)/g, '(?:')
// one job in core's list ("- bg-1: running for 3s — npm run dev (dev server)")
const JOB_LINE: Rule = [new RegExp(`^- (\\S+): (${plainJob}) — (.+)$`), (m) => `- ${m[1]}：${localizeJob(m[2]!)} — ${m[3]}`]

TOOL_FIRST_LINE.push(
  // edits, reads and searches
  [/^Edited (.+) \((\d+) replacements?\)$/, (m) => tr('Edited {path} ({n} replacements)', { path: m[1]!, n: m[2]! })],
  [/^\(empty file\)$/, () => tr('(empty file)')],
  [/^\(no lines at offset (\d+)\)$/, (m) => tr('(no lines at offset {n})', { n: m[1]! })],
  [/^Image file (.+) \((\w+), (\d+)×(\d+), (\d+) KB\)\.( It is too large to attach as a picture\.)?$/, (m) =>
    tr(m[6] ? 'Image {path} ({type}, {w}×{h}, {kb} KB). Too large to attach as a picture.' : 'Image {path} ({type}, {w}×{h}, {kb} KB).', { path: m[1]!, type: m[2]!, w: m[3]!, h: m[4]!, kb: m[5]! })],
  [/^glob failed$/, () => tr('File search failed')],
  [/^grep failed$/, () => tr('Text search failed')],
  [/^Todo list updated \((\d+)\/(\d+) completed\)\.$/, (m) => tr('Plan updated ({done}/{total} done).', { done: m[1]!, total: m[2]! })],
  [/^Unknown skill "([^"]+)"\.(?: Did you mean: (.+)\?)?$/, (m) => (m[2] ? tr('Unknown skill “{name}”. Did you mean: {list}?', { name: m[1]!, list: m[2] }) : tr('Unknown skill “{name}”.', { name: m[1]! }))],
  // code navigation
  [/^No such folder: (.+)$/, (m) => tr('No such folder: {path}', { path: m[1]! })],
  [/^No such file: (.+)$/, (m) => tr('No such file: {path}', { path: m[1]! })],
  [/^No such file or folder: (.+)$/, (m) => tr('No such file or folder: {path}', { path: m[1]! })],
  [/^(.+) is a file — RepoMap maps folders\. Use Read for a single file\.$/, (m) => tr('{path} is a file — RepoMap maps folders. Use Read for a single file.', { path: m[1]! })],
  [/^(.+) is a folder — use RepoMap for folders, CodeOutline for one file\.$/, (m) => tr('{path} is a folder — use RepoMap for folders, CodeOutline for one file.', { path: m[1]! })],
  [/^Nothing to change\.$/, () => tr('Nothing to change.')],
  [/^(.+) changed while renaming — try again\.$/, (m) => tr('{path} changed while renaming — try again.', { path: m[1]! })],
  // background jobs (BashOutput / KillBash; Bash itself is in BASH_ONLY below)
  [/^No background job "([^"]+)"\.$/, (m) => tr('No background job “{id}”.', { id: m[1]! })],
  [/^No background jobs in this session\.$/, () => tr('No background jobs in this session.')],
  [/^Invalid filter regex: (.+)$/, (m) => tr('Invalid filter regex: {error}', { error: m[1]! })],
  [new RegExp(`^(\\S+) already (${plainJob})\\.$`), (m) => tr('{id} already {state}.', { id: m[1]!, state: localizeJob(m[2]!) })],
  [new RegExp(`^Stopped (\\S+) \\((.+)\\); (${plainJob})\\.$`), (m) => tr('Stopped {id} ({command}); {state}.', { id: m[1]!, command: m[2]!, state: localizeJob(m[3]!) })],
  JOB_LINE,
  // the agent loop (loop.ts runTool)
  [/^Unknown tool: (.+)$/, (m) => tr('Unknown tool: {name}', { name: m[1]! })],
  [/^Invalid input for (\S+): ([\s\S]+)$/, (m) => tr('Invalid input for {name}: {error}', { name: m[1]!, error: m[2]! })],
  ...FS_ERROR_LINES,
  ...MAIL_ERROR_LINES,
  [/^Tool (\S+) failed: (.+)$/, (m) => tr('Tool {name} failed: {error}', { name: m[1]!, error: m[2]! })],
  [/^Blocked by a PreToolUse hook: (.+)$/, (m) => tr('Blocked by a PreToolUse hook: {reason}', { reason: m[1] === 'no reason given' ? tr('no reason given') : m[1]! })],
  [/^Interrupted\.$/, () => tr('Interrupted.')],
  [/^Interrupted by the user\.$/, () => tr('Interrupted by the user.')],
  [/^Interrupted by the user before approval\.$/, () => tr('Interrupted by the user before approval.')],
  [/^Interrupted by the user before answering\.$/, () => tr('Interrupted by the user before answering.')],
  [/^PresentPlan is only available in plan mode\. You are no longer in plan mode: carry on with the work\.$/, () => tr('The plan tool only works in plan mode; the agent carried on with the work.')],
  [/^The user answered:$/, () => tr('You answered:')],
)

// a command's own output can say anything: for Bash only core's own lines (start failure, denial, no jobs, background start)
const BASH_ONLY: Rule[] = [
  ...TOOL_FIRST_LINE.filter(([re]) => /Failed to start|denied|Background jobs|Interrupted/.test(re.source)),
  [/^\(no output\)$/, () => tr('(no output)')],
  [/^Started background job (\S+) \(pid (\d+)\)\. It keeps running while you continue\.$/, (m) => tr('Started background job {id} (pid {pid}). It keeps running while you continue.', { id: m[1]!, pid: m[2]! })],
  [new RegExp(`^Background job (\\S+) (${plainJob})\\.( No output\\.)?$`), (m) => tr(m[3] ? 'Background job {id} {state}. No output.' : 'Background job {id} {state}.', { id: m[1]!, state: localizeJob(m[2]!) })],
]
// BashOutput's head line "bg-1 running for 3s: npm run dev" (the command stays as written)
const OUTPUT_HEAD: Rule = [new RegExp(`^(\\S+) (${plainJob}): (.+)$`), (m) => `${m[1]} ${localizeJob(m[2]!)}：${m[3]}`]

/** Lines core adds around a tool's own text: never part of a file or a command's output (their shapes are core's). */
const MARKER_LINES: Rule[] = [
  [/^\.\.\. \[(\d+) characters truncated\] \.\.\.$/, (m) => tr('… [{n} characters left out] …', { n: m[1]! })],
  [/^\[(\d+) earlier characters were dropped from the buffer\]$/, (m) => tr('[{n} earlier characters were dropped from the buffer]', { n: m[1]! })],
]
/** A last line core appends: Read's "more lines" hint, Glob's "(n more)", BashOutput's "no new output", the Bash job hint. */
const TRAILERS: Rule[] = [
  [/^\((\d+) more lines; use offset=(\d+) to continue\)$/, (m) => tr('({n} more lines; continue from line {offset})', { n: m[1]!, offset: m[2]! })],
  [/^\((\d+) more\)$/, (m) => tr('({n} more)', { n: m[1]! })],
  [/^\(no new output\)$/, () => tr('(no new output)')],
  [/^\(no new matching lines\)$/, () => tr('(no new matching lines)')],
  [/^Read new output with BashOutput (\{.+\}); stop it with KillBash (\{.+\})\.$/, (m) => tr('Read new output with BashOutput {read}; stop it with KillBash {kill}.', { read: m[1]!, kill: m[2]! })],
]
const SECTION_LINES: Rule[] = [
  [/^Output so far:$/, () => tr('Output so far:')],
  [/^Output:$/, () => tr('Output:')],
]

/**
 * A tool result shown in a row/card: core's fixed first line, marker lines and last line in the UI language;
 * the rest (file text, diffs, command output, the model's words) as is.
 */
export function localizeToolOutput(text: string, tool?: string): string {
  if (!zh() || !text) return text
  const bash = tool === 'Bash'
  const lines = text.split('\n')
  const first = apply(tool === 'BashOutput' ? [OUTPUT_HEAD, ...TOOL_FIRST_LINE] : bash ? BASH_ONLY : TOOL_FIRST_LINE, lines[0]!)
  if (first !== undefined) lines[0] = first
  // KillBash/BashOutput list every job after a missing id
  if (tool === 'BashOutput' || tool === 'KillBash') for (let i = 1; i < lines.length; i++) lines[i] = apply([JOB_LINE], lines[i]!) ?? lines[i]!
  for (let i = 1; i < lines.length; i++) {
    lines[i] = apply(MARKER_LINES, lines[i]!) ?? lines[i]!
    // Bash's own "Output:" headings only when core wrote the first line
    if (!bash || first !== undefined) lines[i] = apply(SECTION_LINES, lines[i]!) ?? lines[i]!
  }
  const last = lines.length - 1
  if (last > 0 && (!bash || first !== undefined)) lines[last] = apply(TRAILERS, lines[last]!) ?? lines[last]!
  if (tool === 'BashOutput' && last > 0) lines[last] = apply(TRAILERS, lines[last]!) ?? lines[last]!
  return lines.join('\n')
}

/**
 * The header of the language-server note core appends to an edit ("Diagnostics after this edit (tsserver):
 * 1 new error + 2 errors, 1 new warning (3 more were already there before)", without brackets) in the UI language.
 * also "after this edit and the 2 before it in this step" and "after the earlier edit in this step".
 */
export function localizeDiagHead(head: string): string {
  const m = /^Diagnostics after (this edit(?: and the (one|\d+) before it in this step)?|the (?:(\d+) )?earlier edits? in this step) \((.*)\): (.+?)(?: \((\d+) more (?:was|were) already there before\))?$/.exec(head)
  if (!m) return head.replace(/^Diagnostics after this edit/, tr('Language server found problems after this edit'))
  const earlierOnly = !m[1]!.startsWith('this edit')
  const n = m[2] === 'one' ? 1 : Number(m[2] ?? m[3] ?? 1)
  const lead = earlierOnly
    ? tr(n === 1 ? 'Language server found problems after the earlier edit in this step' : 'Language server found problems after the {n} earlier edits in this step', { n })
    : m[2]
      ? tr(n === 1 ? 'Language server found problems after this edit and the one before it' : 'Language server found problems after this edit and the {n} before it', { n })
      : tr('Language server found problems after this edit')
  const already = m[6] ? tr(m[6] === '1' ? '{n} more was already there before' : '{n} more were already there before', { n: m[6] }) : ''
  if (!zh()) return `${lead} (${m[4]}): ${m[5]}${already ? ` (${already})` : ''}`
  const before = already ? `（${already}）` : ''
  return `${lead}（${m[4]}）：${diagCounts(m[5]!)}${before}`
}
/** "1 new error + 2 errors, 1 new warning" → "1 个新错误 + 2 个错误，1 个新警告" (English as is). */
export function diagCounts(s: string): string {
  if (!zh()) return s
  return s
    .replace(/(\d+) new errors?/g, (_, n: string) => tr('{n} new errors', { n }))
    .replace(/(\d+) errors?/g, (_, n: string) => tr('{n} errors', { n }))
    .replace(/(\d+) new warnings?/g, (_, n: string) => tr('{n} new warnings', { n }))
    .replace(/(\d+) warnings?/g, (_, n: string) => tr('{n} warnings', { n }))
    .replace(/, /g, '，')
}

export const SERVER_ERRORS = [
  'The model did not return a valid team plan. No agents were started.',
  'Autonomous development requires at least three model steps.',
  'Autonomous development requires a main chat, Split and the built-in build role with read and edit tools.',
  'Open a Git project with at least one commit to start development.',
  'The starting commit changed. Review the new starting point and send again.',
  'Verify original upstream branches before their handoffs.',
  'Replan this handoff with its original upstream changes.',
  'Dynamic teamwork requires at least two model steps.',
  'The model did not return a valid task list. No actions were run.',
  'The task list could not be saved. Execution stopped.',
  'Planning requires a main chat with the built-in TodoWrite tool.',
  'Leave read-only plan mode before choosing plan and execute.',
  'Planning requires at least two model steps.',
  'Choose an idle main chat outside read-only plan mode.',
  'Plan and execute requires a separate text request.',
  'This server cannot enforce plan-first turns.',
  'no provider available; set an API key',
  'a turn is already running',
  'cannot switch models during a turn',
  'cannot change plugins during a turn',
  'cannot change memory during a turn',
  'busy compacting; it will run afterwards',
  'nothing to steer: no turn is running',
  'stop the running turn before rewinding',
  'stop the running turn before forking the whole conversation',
  'stop the running turn before deleting',
  'sub-agent transcripts cannot be forked; fork the parent session',
  'no such pending message (it may have been sent already)',
  'no such pending request',
  'no such pending question',
  'session not found',
  'not found',
  'this session has no plan',
  'the image is no longer on disk',
  'not an image from this session',
  'unauthorized',
  'the turn failed',
  'this task is already running',
  'prompt is too long',
  'text is too long',
  'query is too long',
  'cwd is not a directory',
  'cwd must be an absolute path',
  'source must be a folder path, a git URL or owner/repo',
  'event stream failed',
  'activity stream failed',
  'Failed to fetch',
] as const

const SERVER_SHAPES: Rule[] = [
  ...MODEL_ERROR_LINES, // a refused model request in the chat (core model-errors.ts)
  [/^not a directory: (.+)$/, (m) => tr('not a directory: {path}', { path: m[1]! })],
  [/^unknown provider (\S+)$/, (m) => tr('unknown provider {provider}', { provider: m[1]! })],
  // MiniMax error 2069 — model retired (e.g. MiniMax-M2). Suggest current ids from the Connections page.
  [
    /^The model "([^"]+)" is no longer available\.?(?:\s*\(2069\))?\.?$/i,
    (m) =>
      tr('The model "{model}" is no longer available. Open Connections, refresh MiniMax, and pick MiniMax-M3.1-Flash or MiniMax-M3.', {
        model: m[1]!,
      }),
  ],
]
const KNOWN = new Set<string>(SERVER_ERRORS)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// longest first, so "session not found" wins over "not found"
const INNER = new RegExp(`(^|: |：)(${[...SERVER_ERRORS].sort((a, b) => b.length - a.length).map(esc).join('|')})(?=$|[.;)])`, 'g')

/**
 * A server or client error in the UI language: the whole message when it is a known one, otherwise known
 * messages at the start or after ": " inside a longer line ("无法重命名：a turn is already running").
 */
export function serverError(msg: string | undefined | null): string {
  if (!msg) return msg ?? ''
  if (!zh()) return msg
  const s = msg.trim()
  if (KNOWN.has(s)) return tr(s)
  const shaped = apply(SERVER_SHAPES, s)
  if (shaped !== undefined) return shaped
  // core's lesson (experience) errors, e.g. approving one that isn't ready
  const lesson = experienceErrorText(s)
  if (lesson !== undefined) return lesson
  return msg.replace(INNER, (_, pre: string, known: string) => pre + tr(known))
}
