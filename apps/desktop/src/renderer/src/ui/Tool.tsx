import { approvalArmLeft, approvalClock, approvalPressAllowed, parseDiff, type ChatItem, type DiffLine } from '@ode/client'
import { StepRewindButton } from './StepRewind'
import './fold-tools.css'
import { useFold } from '../lib/fold-mode'
import { SplitBrief } from './Split'
import { previewCalculation, restricted } from '../lib/fold-inspector'
import { workApproval, workBrowserText, workFile, workPath, workVerb } from '../lib/work-team'
import { teamOutput } from '../lib/split-retries'
import { TableResult } from './WorkTeam'
import { displayTarget } from '../lib/fold-canvas'
import { CanvasBesideChat, FoldToolMark, FoldToolTrace, foldPreview } from './FoldTool'
import { maskCommand, maskOutput, maskText } from '../lib/mask' // commands shown masked (copy keeps the real one)
import {
  FileOutput,
  Table2,
  Layers3,
  Network,
  LocateFixed,
  Braces,
  Shapes,
  Crosshair,
  Waypoints,
  Workflow,
  ShieldCheck,
  CornerRightDown,
  ShieldAlert,
  Link2,
  TextCursorInput,
  Brain,
  Ban,
  Globe,
  ListTree,
  BookOpen,
  ChevronRight,
  CircleAlert,
  Columns2,
  FilePen,
  FileSearch,
  FilePlus2,
  FileText,
  FolderSearch,
  ListChecks,
  Plug,
  Rows3,
  Search,
  Sparkles,
  Square,
  SquareTerminal,
  ShieldOff,
  Wrench,
  CreditCard,
  Send,
  KeyRound,
  UserCog,
  Trash2,
  ExternalLink,
  ArrowUpRight,
  TriangleAlert,
  MessagesSquare,
  GraduationCap,
  FolderInput,
} from 'lucide-react'
import { canTrustSite, sensitiveKind, sensitiveOf, sensitiveReason, sensitiveTitle } from '../lib/sensitive'
import { TrustSiteContext } from '../lib/trust-site'
import { autoDiagnosticsOutcome, codeToolArg, codeToolOutcome, splitAutoDiagnostics } from '../lib/code-tools'
import { diffRowProblems, fileCounts, parseAutoDiag, problemsByLine, sameFile } from '../lib/auto-diag'
import type { StepDiagLink } from '../lib/step-diag'
import { AutoDiagStrip } from './AutoDiagView'
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { JobInfo } from '@ode/server'
import { exploreSummary, type ToolItem } from '../lib/group'
import { thinkingTailPeek } from '../lib/stream-memo'
import { jobStatus, parseBackgroundResult } from '../lib/jobs'
import { isEscalation, outsideSandboxReason } from '../lib/sandbox'
import { CopyButton } from './Code'
import { Collapse } from './Collapse'
import { LinkedOutput, PeekCtx } from './FilePeek'
import { charsLabel, parseWebPage, parseWebResults, type WebPageView, type WebResultView } from '../lib/web-results'
import { Diff, diffStat, type DiffInteract, type DiffMode } from './Diff'
import { diffPeekLine } from '../lib/peek-tools'
import { Kbd } from './Menu'
import { modKey } from './hooks'
import { HookChips } from './HooksView'
import { ToolImages } from './ToolImages'
import { getLocale, t as tr, tn } from '../i18n'
import { localizeToolOutput } from '../lib/core-text'
import { alwaysOffer, REPLAY_WARNING } from '@ode/core/always-offer'
import { DENY_REASON_MAX } from '@ode/core/draft-edit'
import { isSafetyReason, permReason } from '../lib/transcript-text'
import { draftHasPreview, DRAFT_EDIT_DENY } from '../lib/outbound-draft'
import { OutboundDraftBody } from './OutboundDraftCard'
import { parsePastChatList, parsePastChatRead, parsePastChatSearch, splitUsed, type PastChatDoneView, type PastChatListView, type PastChatReadView, type PastChatSearchView } from '../lib/past-chats'
import { dayLabel } from '../lib/usage'
import { baseName, pathWithin, splitDirBase } from '../lib/paths'
import { parseRememberOutput, rememberErrorText, rememberNote, rememberOutcome, rememberRowTone, rememberRowWraps, type RememberView } from '../lib/remember-tool'
import { parseProposeOutput, proposeArg, proposeErrorText, proposeNote, proposeOutcome, proposeReason, proposeRowTone, proposeRowWraps, proposeVerbKey, type ProposeView } from '../lib/propose-tool'
import { parseSymbolsOutput } from '../lib/symbols-view'
import { SymbolsCard } from './SymbolsView'
import { entryProblems, parseFileOpsOutput, sumCounts } from '../lib/file-ops-view'
import { FileOpsCard } from './FileOpsView'

/** the chat's step links (provided by the transcript): check card id → file → earlier edit card id */
export const StepEditsCtx = createContext<((checkId: string) => ReadonlyMap<string, string> | undefined) | undefined>(undefined)

export type Decision = 'approve' | 'approve_always' | 'deny'
/** where an "always" rule is kept (same homes as the Permissions page) */
export type AlwaysScope = 'session' | 'project' | 'local' | 'user'
export const ALWAYS_SCOPES: AlwaysScope[] = ['session', 'local', 'project', 'user']
export function alwaysScopeLabel(s: AlwaysScope): string {
  if (s === 'local') return tr('This project (this computer)')
  if (s === 'project') return tr('This project (shared with the repo)')
  if (s === 'user') return tr('All projects')
  return tr('This chat')
}
/** the last scope picked on an "always outside the sandbox" card (kept for the next card) */
let lastAlwaysScope: AlwaysScope = 'session'

/** mcp__server__tool → {server, tool} */
export function mcpParts(name: string) {
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? { server: m[1]!, tool: m[2]! } : undefined
}

/** A path relative to the chat's folder; the folder itself reads as ".". */
export const rel = (p: string | undefined, cwd?: string) => {
  if (!p || !cwd) return p ?? ''
  // Windows folders too (C:\proj\src\a.ts → src\a.ts; drive letter case and / vs \ don't matter)
  const inner = pathWithin(p, cwd)
  return inner === undefined ? p : inner || '.'
}

/** One-line summary of a tool call's input. */
export function toolArg(name: string, input: any, cwd?: string): string {
  if (!input || typeof input !== 'object') return ''
  switch (name) {
    case 'OfficeGraphic':
      return workPath(input.name) ? workPath(input.name) + '.png' : ''
    case 'OfficeSlides':
      return workPath(input.name) ? workPath(input.name) + '.pptx' : ''
    case 'BrowserOpen':
      return shortUrl(maskText(String(input.url ?? '')))
    case 'BrowserFollow':
      return Number.isSafeInteger(input.link) ? (getLocale() === 'zh-CN' ? '链接 ' : 'Link ') + input.link : ''
    case 'OfficePDF':
      return workPath(input.file_path).split('/').pop() || (workPath(input.name) ? workPath(input.name) + '.pdf' : '')
    case 'BrowserInspect':
      return workPath(input.file_path).split('/').pop() ?? ''
    case 'OfficeExport':
      return input.format === 'both' ? 'Word · Excel' : input.format === 'docx' ? 'Word' : input.format === 'xlsx' ? 'Excel' : ''
    case 'AnalyzeTable':
      return [workPath(input.file_path).split('/').pop(), input.sheet ? maskText(String(input.sheet)) : ''].filter(Boolean).join(' · ')
    case 'WorkTeam':
      return ''
    case 'WebSearch':
      return [input.query, input.site ? `site:${input.site}` : '', input.recency ? tr(`past ${input.recency}`) : ''].filter(Boolean).map(String).join(' · ')
    // the words looked for (and "every folder"), or the chat opened (and the part it jumped to)
    case 'PastChats':
      if (input.open) return [String(input.open).slice(0, 8), input.around ? tr('around “{words}”', { words: String(input.around) }) : ''].filter(Boolean).join(' · ')
      // the file asked about / "latest chats" (same order the tool reads its input in)
      if (typeof input.file === 'string' && input.file.trim()) return [rel(input.file.trim(), cwd), input.scope === 'all' ? tr('every folder') : ''].filter(Boolean).join(' · ')
      if (input.recent && !String(input.query ?? '').trim()) return [tr('latest chats'), input.scope === 'all' ? tr('every folder') : ''].filter(Boolean).join(' · ')
      return [input.query ? String(input.query) : '', input.scope === 'all' ? tr('every folder') : ''].filter(Boolean).join(' · ')
    case 'PageFind':
      return [shortUrl(String(input.url ?? '')), maskText(String(input.query ?? ''))].filter(Boolean).join(' · ')
    case 'PageRead':
    case 'WebFetch':
      return shortUrl(String(input.url ?? ''))
    case 'Bash':
      return maskCommand(String(input.command ?? ''))
    case 'Read': {
      const target = rel(input.file_path ?? input.path, cwd)
      const detail = input.sheet ? maskText(String(input.sheet)) : Number.isInteger(input.page) ? (getLocale() === 'zh-CN' ? '第 ' + input.page + ' 页' : 'Page ' + input.page) : ''
      return [target, detail].filter(Boolean).join(' · ')
    }
    case 'Write':
    case 'Edit':
    case 'LS':
      return rel(input.file_path ?? input.path, cwd)
    case 'Grep':
    {
      // searching the chat's own folder needs no "in …" (it used to print the whole absolute path)
      const where = input.path ? rel(String(input.path), cwd) : ''
      return `${input.pattern}${where && where !== '.' ? ` in ${where}` : ''}`
    }
    case 'Glob':
      return String(input.pattern ?? '')
    case 'CodeOutline':
    case 'CodeSymbol':
    case 'CodeImpact':
    case 'CodeCalls':
    case 'Diagnostics':
    case 'FindReferences':
    case 'GoToDefinition':
    case 'TypeInfo':
    case 'Symbols':
    case 'RenameSymbol':
    case 'MoveFile':
      return codeToolArg(name, input, (p) => rel(p, cwd)) ?? ''
    case 'RepoMap': {
      const where = input.path ? rel(input.path, cwd) : ''
      const focus = Array.isArray(input.focus) && input.focus.length ? `focus ${input.focus.slice(0, 3).join(', ')}${input.focus.length > 3 ? '…' : ''}` : ''
      return [where, focus].filter(Boolean).join(' · ')
    }
    case 'Skill':
      return String(input.name ?? '')
    case 'Remember':
      return String(input.memory ?? '').replace(/\s+/g, ' ').trim()
    // the lesson's title (the verb already says lesson or skill)
    case 'ProposeExperience':
      return proposeArg(input)
    case 'BashOutput':
      return `${input.bash_id ?? 'all jobs'}${input.filter ? ` /${input.filter}/` : ''}`
    case 'KillBash':
      return String(input.bash_id ?? '')
    default: {
      const s = JSON.stringify(input)
      return s === '{}' ? '' : s.slice(0, 140)
    }
  }
}

/** Tool verbs (running, done, plain form for “Didn’t …” / “Couldn’t …”); English keys, translated where shown. */
export const VERB: Record<string, [string, string, string]> = {
  Read: ['Reading', 'Read', 'read'],
  Grep: ['Searching', 'Searched', 'search'],
  Glob: ['Finding files', 'Found files', 'find files'],
  RepoMap: ['Mapping the code', 'Mapped the code', 'map the code'],
  CodeOutline: ['Outlining', 'Outlined', 'outline'],
  CodeSymbol: ['Looking up', 'Looked up', 'look up'],
  CodeImpact: ['Checking impact of', 'Checked impact of', 'check impact of'],
  CodeCalls: ['Tracing calls of', 'Traced calls of', 'trace calls of'],
  Diagnostics: ['Checking', 'Checked', 'check'],
  FindReferences: ['Finding references to', 'Found references to', 'find references to'],
  GoToDefinition: ['Finding the definition of', 'Found the definition of', 'find the definition of'],
  TypeInfo: ['Checking the type of', 'Checked the type of', 'check the type of'],
  Symbols: ['Looking up symbols', 'Looked up symbols', 'look up symbols'],
  RenameSymbol: ['Renaming', 'Renamed', 'rename'],
  MoveFile: ['Moving', 'Moved', 'move'],
  LS: ['Listing', 'Listed', 'list'],
  Bash: ['Running', 'Ran', 'run'],
  Edit: ['Editing', 'Edited', 'edit'],
  Write: ['Writing', 'Wrote', 'write'],
  Skill: ['Loading skill', 'Loaded skill', 'load skill'],
  Remember: ['Remembering', 'Remembered', 'remember'],
  PastChats: ['Looking back at earlier chats', 'Looked back at earlier chats', 'look back at earlier chats'],
  'PastChats.open': ['Reading an earlier chat', 'Read an earlier chat', 'read an earlier chat'],
  'PastChats.recent': ['Looking at the latest chats', 'Looked at the latest chats', 'look at the latest chats'],
  'PastChats.file': ['Finding the chats that changed a file', 'Found the chats that changed a file', 'find the chats that changed a file'],
  WebFetch: ['Reading web page', 'Read web page', 'read web page'],
  WebSearch: ['Searching the web', 'Searched the web', 'search the web'],
  BashOutput: ['Reading job output', 'Read job output', 'read job output'],
  KillBash: ['Stopping job', 'Stopped job', 'stop job'],
  ProposeExperience: ['Suggesting a lesson', 'Suggested a lesson', 'suggest a lesson'],
  'ProposeExperience.skill': ['Suggesting a skill', 'Suggested a skill', 'suggest a skill'],
}

export function toolIcon(name: string, size = 14) {
  if (mcpParts(name)) return <Plug size={size} />
  const I = { WorkTeam: Layers3, OfficeExport: FileOutput, OfficePDF: FileOutput, OfficeSlides: FileOutput, OfficeGraphic: FileOutput, BrowserOpen: Globe, BrowserFollow: Globe, BrowserInspect: Globe, AnalyzeTable: Table2, Read: FileText, Grep: Search, Glob: FolderSearch, LS: FolderSearch, RepoMap: Network, CodeOutline: ListTree, CodeSymbol: Crosshair, CodeImpact: Waypoints, CodeCalls: Workflow, Diagnostics: ShieldCheck, FindReferences: Link2, GoToDefinition: LocateFixed, TypeInfo: Braces, Symbols: Shapes, RenameSymbol: TextCursorInput, MoveFile: FolderInput, Bash: SquareTerminal, BashOutput: SquareTerminal, KillBash: Square, Edit: FilePen, Write: FilePlus2, Skill: Sparkles, ProposeExperience: GraduationCap, Remember: Brain, WebSearch: Globe, WebFetch: FileText, PageRead: FileText, PageFind: Search, PastChats: MessagesSquare, TodoWrite: ListChecks }[name] ?? Wrench
  return <I size={size} />
}

/** tools whose failure still means the step happened (a command that exited non-zero still ran) */
const RAN_EVEN_IF_FAILED = new Set(['Bash'])

/** the English key for a step that didn't happen — declined/blocked → “Didn’t …”, failed → “Couldn’t …” */
export function notDoneKey(name: string, status: ToolItem['status']): string | undefined {
  const v = VERB[name]
  if (!v) return
  if (status === 'denied') return `Didn’t ${v[2]}`
  if (status === 'error' && !RAN_EVEN_IF_FAILED.has(name)) return `Couldn’t ${v[2]}`
}

/** the English key for a step that is waiting for approval — it hasn't happened yet: “Wants to …” */
export function aboutToKey(name: string): string | undefined {
  const v = VERB[name]
  return v ? `Wants to ${v[2]}` : undefined
}

/** which kind of PastChats call — the tool reads open, then file, then recent (only without words), then search */
export function pastChatsKey(input: unknown): string {
  const i = (input ?? {}) as any
  if (i.open) return 'PastChats.open'
  if (typeof i.file === 'string' && i.file.trim()) return 'PastChats.file'
  if (i.recent && !String(i.query ?? '').trim()) return 'PastChats.recent'
  return 'PastChats'
}

/** the VERB entry of a call (PastChats / ProposeExperience by their input) */
export function verbKey(t: Pick<ToolItem, 'name' | 'input'>): string {
  if (t.name === 'PastChats') return pastChatsKey(t.input)
  if (t.name === 'ProposeExperience') return proposeVerbKey(t.input)
  return t.name
}

export function verb(t: ToolItem) {
  const work = workVerb(t, getLocale() === 'zh-CN')
  if (work) return work
  const mcp = mcpParts(t.name)
  if (mcp) return `${mcp.server} · ${mcp.tool}`
  const key = verbKey(t)
  const v = VERB[key]
  if (!v) return t.name
  if (t.status === 'awaiting') return tr(aboutToKey(key)!)
  const not = notDoneKey(key, t.status)
  return tr(not ?? v[t.status === 'running' ? 0 : 1])
}

/** the core's denial text is written for the model ("Do not retry it unchanged") — never show it as output */
export const isUserDenial = (t: ToolItem) => t.status === 'denied' && t.permission?.decision === 'deny'

/** one short line saying why a step failed, shown on the row without opening it */
export function failHint(t: ToolItem, cwd?: string): string | undefined {
  if (t.status !== 'error' || !t.output || t.name === 'Bash') return
  // a refused lesson suggestion says why in words
  const refused = t.name === 'ProposeExperience' ? proposeErrorText(t.output) : t.name === 'Remember' ? rememberErrorText(t.output) : undefined
  if (refused) return refused
  const text = localizeToolOutput(t.output, t.name)
  const line = (cwd ? text.split(cwd + '/').join('') : text)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^<\/?web-content/.test(l))
  if (!line) return
  return line.length > 110 ? line.slice(0, 109) + '…' : line
}

/** a web address without the scheme and “www.” (rows have little room; the full address is the tooltip) */
export const shortUrl = (url: string) => url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')

export function outcome(t: ToolItem): string | undefined {
  if (t.status !== 'done' || !t.output) return
  const n = t.output.split('\n').filter(Boolean).length
  if (t.name === 'Verify') {
    const m = /Console errors: (\d+); failed network requests observed: (\d+)/.exec(t.output)
    // interaction steps come first; they are what the user asked to check
    const st = /^Steps: (\d+)\/(\d+) passed\./m.exec(t.output)
    const steps = st ? [tr('{passed}/{total} steps passed', { passed: st[1]!, total: st[2]! })] : []
    if (m) return [...steps, tn(Number(m[1]), '{n} console error', '{n} console errors'), tn(Number(m[2]), '{n} failed request', '{n} failed requests')].join(' · ')
  }
  if (t.images?.length) return tn(t.images.length, 'image', '{n} images')
  if (t.name === 'Read') return tn(n, '{n} line', '{n} lines')
  if (t.name === 'ProposeExperience') return proposeOutcome(parseProposeOutput(t.output), t.input)
  if (t.name === 'Remember') return rememberOutcome(parseRememberOutput(t.output))
  if (t.name === 'Reminders') {
    const m = /^(\d+) reminders? /.exec(t.output)
    return m ? tn(Number(m[1]), '{n} reminder', '{n} reminders') : /^No reminders/.test(t.output) ? tr('none set') : undefined
  }
  if (t.name === 'WebSearch') {
    const r = parseWebResults(t.output)
    return r ? tn(r.results.length, '{n} result', '{n} results') : /^No results/.test(t.output) ? tr('no results') : undefined
  }
  if (t.name === 'PastChats') {
    const r = parsePastChatSearch(t.output)
    if (r) return tn(r.hits.length, '{n} chat', '{n} chats')
    const c = parsePastChatRead(t.output)
    if (c) return tn(c.messages, '{n} message', '{n} messages')
    const l = parsePastChatList(t.output)
    if (l) return tn(l.chats.length, '{n} chat', '{n} chats')
    return /^No earlier chat (mentions|changed) |^There are no earlier chats to look back at/.test(t.output) ? tr('no chats found') : undefined
  }
  if (t.name === 'WebFetch') {
    const p = parseWebPage(t.output)
    return p ? (p.needsScript ? tr('{site} · needs JavaScript', { site: p.site }) : p.empty ? tr('{site} · no readable text', { site: p.site }) : tr('{site} · {chars} chars', { site: p.site, chars: charsLabel(p.chars) })) : undefined
  }
  if (t.name === 'Grep') return /no matches/i.test(t.output) ? tr('no matches') : tn(n, '{n} match', '{n} matches')
  if (t.name === 'CodeOutline' || t.name === 'CodeSymbol' || t.name === 'CodeImpact' || t.name === 'CodeCalls' || t.name === 'Diagnostics' || t.name === 'FindReferences' || t.name === 'GoToDefinition' || t.name === 'TypeInfo' || t.name === 'Symbols' || t.name === 'RenameSymbol' || t.name === 'MoveFile') return codeToolOutcome(t.name, t.output)
  if (t.name === 'RepoMap') {
    const m = / — (\d+) source files?/.exec(t.output)
    return m ? tn(Number(m[1]), '{n} file', '{n} files') : undefined
  }
  if (t.name === 'Glob') return /no files/i.test(t.output) ? tr('no files') : tn(n, '{n} file', '{n} files')
}

export const Spinner = ({ size = 12 }: { size?: number }) => <span className="spinner" style={{ width: size, height: size }} aria-label={tr('running')} />

export function StatusMark({ t }: { t: ToolItem }) {
  if (t.status === 'running') return <Spinner />
  if (t.status === 'error') return <span className="st err"><CircleAlert size={13} /> {tr('Failed')}</span>
  if (t.status === 'denied') return <span className="st denied"><Ban size={13} /> {t.permission?.decision === 'deny_hook' ? tr('Blocked') : tr('Denied')}</span>
  if (t.status === 'awaiting') return <span className="st wait">{tr('Needs approval')}</span>
  const o = outcome(t)
  const tone = t.name === 'Remember' ? rememberRowTone(t.status) : proposeRowTone(t.status, t.output)
  return o ? <span className={`st muted${tone ? ` tone-${tone}` : ''}`}>{o}</span> : null
}

export function PermNote({ t }: { t: ToolItem }) {
  const p = t.permission
  if (!p?.decision || p.decision === 'allow') return p?.review && p.decision === 'allow' ? <div className="perm-note review" data-testid="perm-review">{tr('Auto-review let it through: {why}', { why: p.review })}</div> : null
  // a plain “no” is already on the row (Didn’t … · Denied); only a reason or the sandbox note adds anything
  if (p.decision === 'deny' && p.outsideSandbox === undefined && !p.message?.trim()) return null
  return (
    <div className={`perm-note ${p.decision.startsWith('deny') && !(p.decision === 'deny' && p.outsideSandbox === undefined) ? 'deny' : ''}`}>
      {p.decision === 'approve' && (p.edited ? tr('Edited, then approved') : p.outsideSandbox !== undefined ? tr('Allowed once · ran outside the sandbox') : p.sensitive ? tr('Allowed once · sensitive action') : tr('Allowed once'))}
      {p.decision === 'approve_always' && (
        <>
          {p.scope === 'user' ? tr('Always allowed in all projects') : p.scope === 'project' || p.scope === 'local' ? tr('Always allowed in this project') : tr('Allowed for this session')} · <code>{p.rule}</code>
          {p.scope && p.scope !== 'session' ? <span className="faint"> · {tr('Remove it any time in Settings → Permissions')}</span> : null}
        </>
      )}
      {p.decision === 'deny' && (p.outsideSandbox !== undefined ? <>{tr('Denied · stayed in the sandbox')}{p.message ? <> — “{p.message}”</> : ''}</> : p.message?.trim() ? <>{tr('You said:')} “{p.message?.trim()}”</> : null)}
      {p.decision === 'deny_rule' && tr('Blocked by a deny rule')}
      {p.decision === 'deny_hook' && <>{tr('Blocked by a PreToolUse hook')}{p.message ? <> — {p.message}</> : ''}</>}
    </div>
  )
}

/** the file a tool's output is about when the output itself doesn't name it (Read rows, CodeOutline ranges) */
const outputFile = (t: ToolItem): string | undefined => (t.name === 'Read' ? t.input?.file_path : t.name === 'CodeOutline' ? t.input?.path : undefined)

export const clip = (s: string, n = 8000) => (s.length > n ? s.slice(0, n) + `\n… ${tr('{n} more characters', { n: s.length - n })}` : s)

/** Compact one-line tool row that expands to its output. */
export function ToolRow({ t, cwd, nested, step }: { t: ToolItem; cwd?: string; nested?: boolean; /** an earlier MoveFile / RenameSymbol of a batched step */ step?: StepDiagLink }) {
  const fold = useFold()
  const mcp = fold && !!mcpParts(t.name)
  const [open, setOpen] = useState(t.name === 'WebSearch' && t.status === 'done' && !nested)
  // a live search starts collapsed (running) — open it once the results land
  useEffect(() => {
    if (t.name === 'WebSearch' && t.status === 'done' && !nested) setOpen(true)
  }, [t.name, t.status, nested])
  const web = t.name === 'WebSearch' && t.status === 'done' && t.output ? parseWebResults(t.output) : undefined
  const table = previewCalculation(t)
  const browser = workBrowserText(t)
  const office = (t.name === 'OfficeExport' || t.name === 'OfficePDF' || t.name === 'OfficeSlides' || t.name === 'OfficeGraphic') && t.status === 'done' ? teamOutput(t.output)?.files : undefined
  const page = (t.name === 'WebFetch' || t.name === 'PageRead') && t.status === 'done' && t.output ? parseWebPage(t.output) : undefined
  // PastChats answers as a list of chats / a short transcript (the raw text stays for anything else)
  const pastHits = t.name === 'PastChats' && t.status === 'done' ? parsePastChatSearch(t.output) : undefined
  const pastRead = t.name === 'PastChats' && t.status === 'done' && !pastHits ? parsePastChatRead(t.output) : undefined
  const pastList = t.name === 'PastChats' && t.status === 'done' && !pastHits && !pastRead ? parsePastChatList(t.output) : undefined
  const arg = mcp ? '' : pastRead ? (pastRead.title ? `“${pastRead.title}”` : tr('(untitled chat)')) : toolArg(t.name, t.input, cwd)
  // a suggested lesson opens as the lesson itself (the raw text was written for the model)
  const refused = t.name === 'ProposeExperience' && t.status === 'error' ? proposeErrorText(t.output) : undefined
  const proposed: ProposeView | undefined = t.name === 'ProposeExperience' && t.status === 'done' ? parseProposeOutput(t.output) : refused ? { state: 'failed', error: refused } : undefined
  // a Remember call opens as the fact it saved (or why it didn't)
  const remRefused = t.name === 'Remember' && t.status === 'error' ? rememberErrorText(t.output) : undefined
  const remembered: RememberView | undefined = t.name === 'Remember' && t.status === 'done' ? parseRememberOutput(t.output) : remRefused ? { state: 'failed', error: remRefused } : undefined
  // a Symbols answer opens as a tree (one file) or a list grouped by file (a search)
  const symbols = t.name === 'Symbols' && t.status === 'done' && !t.isError ? parseSymbolsOutput(t.output) : undefined
  // a MoveFile / RenameSymbol result opens as the files it touched, grouped by folder
  const fileOps = (t.name === 'MoveFile' || t.name === 'RenameSymbol') && t.status === 'done' && !t.isError ? parseFileOpsOutput(t.name, splitAutoDiagnostics(t.output).body) : undefined
  // the row's own check (it was the step's last edit) or, for an earlier one, the step's check of its files
  const opsDiag = fileOps ? splitAutoDiagnostics(t.output).diag : undefined
  const opsStep = useMemo(() => (fileOps && !opsDiag && step?.all ? sumCounts(entryProblems(fileOps, step.all, cwd, (p) => !!step.laterPaths?.some((l) => sameFile(l, p, cwd) || sameFile(p, l, cwd))).values()) : undefined), [fileOps && t.output, opsDiag, step, cwd]) // eslint-disable-line react-hooks/exhaustive-deps
  const checkEdits = useContext(StepEditsCtx)
  const opsEditLinks = useMemo(() => (opsDiag?.earlier ? checkEdits?.(t.id) : undefined), [opsDiag?.earlier, checkEdits, t.id])
  const has = !isUserDenial(t) && (!!t.output || (fold && (mcp || t.output === '')))
  const hint = failHint(fold && t.status === 'error' && t.output ? { ...t, output: maskOutput(t.output) } : t, cwd)
  const remRow = rememberRowWraps(t.name)
  const wrap = proposeRowWraps(t.name) || remRow
  const tone = remRow ? rememberRowTone(t.status) : proposeRowTone(t.status, t.output)
  const plainArg = t.name === 'ProposeExperience' || t.name === 'ScheduleTask' || t.name === 'ChangeScheduledTask' || remRow
  return (
    <div className={`trow ${t.status} ${nested ? 'nested' : ''} ${open ? 'open' : ''} ${t.name === 'PastChats' ? 'pastchats' : ''}${wrap ? ' wrap2' : ''}${tone ? ` tone-${tone}` : ''}`} data-testid={remRow ? 'remember-row' : wrap ? 'propose-row' : undefined} data-tool-id={t.id}>
      <button className="trow-head" onClick={() => has && setOpen(!open)} aria-expanded={has ? open : undefined} disabled={!has}>
        <span className="trow-icon">{toolIcon(t.name)}</span>
        <span className="trow-verb">{verb(t)}</span>
        {mcp && <span className="fold-tool-type">MCP</span>}
        {arg && <span className={`trow-arg ${plainArg ? 'plain' : 'mono'}`} title={t.name === 'WebFetch' ? String(t.input?.url ?? '') : plainArg ? arg : undefined}>{arg}</span>}
        <span className="grow" />
        {opsDiag && (
          <span className={`pill ${opsDiag.count || !opsDiag.warnings ? 'err-pill' : 'warn-pill'}`} data-testid="fileops-diag-pill" title={opsDiag.head}>
            {opsDiag.count || !opsDiag.warnings ? <CircleAlert size={11} aria-hidden /> : <TriangleAlert size={11} aria-hidden />} {autoDiagnosticsOutcome(opsDiag.head)}
          </span>
        )}
        {opsStep && (opsStep.errors || opsStep.warnings ? (
          <span className={`pill ${opsStep.errors ? 'err-pill' : 'warn-pill'}`} data-testid="step-diag-pill" title={tr("Found when the step's edits were checked after its last edit")}>
            {opsStep.errors ? <CircleAlert size={11} aria-hidden /> : <TriangleAlert size={11} aria-hidden />} {[opsStep.errors ? tn(opsStep.errors, '{n} error', '{n} errors') : '', opsStep.warnings ? tn(opsStep.warnings, '{n} warning', '{n} warnings') : ''].filter(Boolean).join(', ')}
          </span>
        ) : step?.parsed ? (
          <span className="pill ok-pill" data-testid="step-diag-pill" title={tr("Checked after the step's last edit: no new problems in these files.")}>
            <ShieldCheck size={11} aria-hidden /> {tr('Checked')}
          </span>
        ) : null)}
        <StatusMark t={t} />
        {fold && !wrap && <FoldToolMark t={t} />}
        {has && <ChevronRight size={14} className="chev" />}
      </button>
      {/* MoveFile / RenameSymbol (any recorded edit step shown as a row) can rewind to before it too */}
      {t.status === 'done' && (
        <span className="trow-step">
          <StepRewindButton id={t.id} />
        </span>
      )}
      {hint && !open && <div className="trow-hint" data-testid="trow-hint">{hint}</div>}
      <PermNote t={t} />
      <HookChips hooks={t.hooks} />
      {t.images?.length ? <ToolImages t={t} /> : null}
      <Collapse open={open && has}>
        <div className="trow-body">
          {fold && <FoldToolTrace t={t} mcp={mcp} />}
          {table ? <><TableResult table={table} expanded />{browser && <details><summary>{getLocale() === 'zh-CN' ? '页面原文' : 'Page text'}</summary>
              <pre className="out web-page-text">{clip(browser)}</pre></details>}</> :
            browser !== undefined ? <pre className="out web-page-text">{clip(browser)}</pre> :
            t.name === 'AnalyzeTable' && restricted(t) ? null :
            Array.isArray(office) ? <pre className="out">{office.filter(workFile).map(f => f.path).join('\n')}</pre> :
            fold && !t.output ? null : proposed ? <ProposeCard v={proposed} input={t.input} /> : remembered ? <RememberCard v={remembered} input={t.input} /> : web ? <WebResultList results={web.results} /> : page ? <WebPageCard page={page} /> : pastHits ? <PastChatHits r={pastHits} /> : pastRead ? <PastChatTranscript r={pastRead} /> : pastList ? <PastChatRecaps r={pastList} cwd={cwd} /> : symbols ? <SymbolsCard v={symbols} raw={t.output ?? ''} {...(cwd ? { cwd } : {})} /> : fileOps ? <FileOpsCard v={fileOps} raw={t.output ?? ''} {...(cwd ? { cwd } : {})} {...(step ? { step } : {})} {...(opsEditLinks?.size ? { editLinks: opsEditLinks } : {})} onJump={jumpToToolCard} /> : <LinkedOutput className={`out ${t.isError ? 'err' : ''}`} text={clip(localizeToolOutput(t.output ?? '', t.name))} tool={t.name} file={outputFile(t)} cwd={cwd} />}
        </div>
      </Collapse>
    </div>
  )
}

// a refused suggestion can be far over the limit; show its start
const clipLesson = (s: string) => (s.length > 400 ? s.slice(0, 399) + '…' : s)

/** an open ProposeExperience row — the lesson as suggested, where it applies, and what happens next */
export function ProposeCard({ v, input }: { v: ProposeView; input: unknown }) {
  const i = (input ?? {}) as any
  const skill = (v.kind ?? i.kind) === 'skill'
  const scope = (v.scope ?? i.scope) === 'user' ? tr('Everywhere') : tr('This project')
  const reason = proposeReason(v)
  return (
    <div className={`propose-card ${v.state}`} data-testid="propose-card">
      <div className="propose-meta">
        <span className="propose-kind">{tr(skill ? 'Skill' : 'Rule')}</span>
        <span>{scope}</span>
      </div>
      {i.text ? <div className={`propose-text ${skill ? 'steps' : ''}`}>{v.state === 'failed' ? clipLesson(String(i.text)) : String(i.text)}</div> : null}
      <div className="propose-note">{proposeNote(v)}</div>
      {reason && <div className="propose-reason">{reason}</div>}
    </div>
  )
}

/** an open Remember row — the fact, where it applies, and what happens next */
export function RememberCard({ v, input }: { v: RememberView; input: unknown }) {
  const i = (input ?? {}) as any
  const text = v.text ?? String(i.memory ?? '').trim()
  const scope = v.state === 'duplicate' ? undefined : (v.scope ?? (i.scope === 'project' ? 'project' : 'user')) === 'project' ? tr('This project') : tr('Everywhere')
  return (
    <div className={`propose-card remember-card ${v.state}`} data-testid="remember-card">
      <div className="propose-meta">
        <span className="propose-kind">{tr('Memory')}</span>
        {scope && <span>{scope}</span>}
      </div>
      {text ? <div className="propose-text">{v.state === 'failed' ? clipLesson(text) : text}</div> : null}
      <div className="propose-note">{rememberNote(v)}</div>
      {v.state !== 'failed' && <div className="propose-reason remember-where">{tr('You can review or forget it in Settings → Memory.')}</div>}
    </div>
  )
}

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const pastPlace = (p: string) => (p === 'this folder' ? tr('this folder') : baseName(p))

/** opens an earlier chat from its card (the app resolves the short id); unset = the cards show the id only */
export const PastChatOpenContext = createContext<((id: string, title?: string) => void) | undefined>(undefined)

/** "Open" on a past-chat card — the short id stays in the tooltip */
export function PastChatOpenButton({ id, title, className = 'pc-open', onOpen }: { id: string; title?: string; className?: string; onOpen?: (id: string, title?: string) => void }) {
  const ctx = useContext(PastChatOpenContext)
  const open = onOpen ?? ctx
  const name = title || tr('(untitled chat)')
  if (!open)
    return (
      <span className="pc-hit-id mono" title={tr('Chat id')}>
        {id.slice(0, 8)}
      </span>
    )
  return (
    <button type="button" className={`btn xs ghost ${className}`} data-id={id} title={tr('Open this chat · {id}', { id: id.slice(0, 8) })} aria-label={tr('Open the earlier chat “{title}”', { title: name })} onClick={() => open(id, title)}>
      <ArrowUpRight size={12} aria-hidden /> {tr('Open')}
    </button>
  )
}

/** the meta line of a past-chat card — parts joined by " · ", the command share of the edits as a chip */
export function PastChatMeta({ parts, edits, commandEdits, className = 'pc-hit-meta' }: { parts: Array<string | undefined | false>; edits?: number; commandEdits?: number; className?: string }) {
  const e = edits ? pastChatEditsParts(edits, commandEdits) : undefined
  const items: ReactNode[] = parts.filter((x): x is string => !!x)
  if (e)
    items.push(
      <span key="edits" className="pc-edits">
        {e.base}
        {e.cmd && (
          <span className="pc-cmd-edit" title={pastChatEditsLabel(edits!, commandEdits)}>
            <SquareTerminal size={11} aria-hidden /> {e.cmd}
          </span>
        )}
      </span>,
    )
  return (
    <div className={className}>
      {items.map((x, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden> · </span>}
          {x}
        </Fragment>
      ))}
    </div>
  )
}

/** what a PastChats search found — the chats, newest-match first, with the words that matched */
export function PastChatHits({ r }: { r: PastChatSearchView }) {
  const today = localDay()
  const note = r.partial ? tr('No chat has all of these words; these have some of them.') : r.where === 'widened' ? tr('Nothing in this folder, so the agent looked in every folder.') : r.where === 'here' ? tr('From chats in this folder.') : tr('From chats in every folder.')
  return (
    <div className="pc" data-testid="pc-hits">
      <div className="pc-note">{note}</div>
      <ol className="pc-hits" aria-label={tr('Earlier chats found')}>
        {r.hits.map((h) => (
          <li key={h.id} className="pc-hit">
            <MessagesSquare size={14} className="pc-hit-icon" aria-hidden />
            <div className="pc-hit-main">
              <div className="pc-hit-title">{h.title ?? tr('(untitled chat)')}</div>
              <div className="pc-hit-meta">
                {[dayLabel(h.day, today), h.place ? pastPlace(h.place) : '', h.matches ? tn(h.matches, '{n} matching message', '{n} matching messages') : tr('title matches')].filter(Boolean).join(' · ')}
                {h.has?.map((w) => (
                  <span key={w} className="pc-word">
                    {w}
                  </span>
                ))}
              </div>
              {h.snippet && <div className="pc-hit-snippet">{h.snippet}</div>}
              {h.done && <PastChatDone d={h.done} />}
            </div>
            <PastChatOpenButton id={h.id} {...(h.title !== undefined ? { title: h.title } : {})} />
          </li>
        ))}
      </ol>
    </div>
  )
}

/** "2 edits of the file (1 by a command)" — how an earlier chat changed the file asked about */
export function pastChatEditsLabel(edits: number, commandEdits?: number): string {
  const base = tn(edits, '{n} edit of the file', '{n} edits of the file')
  if (!commandEdits) return base
  // picked here, not by tn: zh has one plural form, but "by a command" and "all by commands" say different things
  if (commandEdits >= edits) return `${base} ${edits === 1 ? tr('(by a command)') : tr('(all by commands)')}`
  return `${base} ${commandEdits === 1 ? tr('({n} by a command)', { n: 1 }) : tr('({n} by commands)', { n: commandEdits })}`
}

/** the same as pastChatEditsLabel, split so the command share can be shown as a chip */
export function pastChatEditsParts(edits: number, commandEdits?: number): { base: string; cmd?: string } {
  const base = tn(edits, '{n} edit of the file', '{n} edits of the file')
  if (!commandEdits) return { base }
  if (commandEdits >= edits) return { base, cmd: edits === 1 ? tr('by a command') : tr('all by commands') }
  return { base, cmd: commandEdits === 1 ? tr('{n} by a command', { n: 1 }) : tr('{n} by commands', { n: commandEdits }) }
}

/** what an earlier chat did — the files it changed (as chips) and how many commands it ran */
export function PastChatDone({ d, cwd }: { d: PastChatDoneView; cwd?: string }) {
  if (!d.changed.length && !d.commands) return null
  return (
    <div className="pc-done" aria-label={tr('What that chat did')}>
      {d.changed.length > 0 && <FilePen size={12} className="pc-done-icon" aria-hidden />}
      {d.changed.map((f) => (
        <span key={f} className="pc-file mono" title={f}>
          {cwd && f.startsWith(cwd + '/') ? f.slice(cwd.length + 1) : f}
        </span>
      ))}
      {d.more > 0 && <span className="pc-more">{tn(d.more, '+{n} more file', '+{n} more files')}</span>}
      {d.commands > 0 && (
        <span className="pc-cmds">
          <SquareTerminal size={12} aria-hidden /> {tn(d.commands, 'ran {n} command', 'ran {n} commands')}
        </span>
      )}
    </div>
  )
}

/** a PastChats `recent` / `file` answer — each chat as a recap card: what was asked, what it changed, how it ended */
export function PastChatRecaps({ r, cwd }: { r: PastChatListView; cwd?: string }) {
  const today = localDay()
  const file = r.file ? (cwd && r.file.startsWith(cwd + '/') ? r.file.slice(cwd.length + 1) : r.file) : ''
  const note =
    r.kind === 'file'
      ? r.where === 'widened'
        ? tr('No chat in this folder changed {file}, so the agent looked in every folder.', { file })
        : tn(r.chats.length, '{n} earlier chat changed {file}, newest first.', '{n} earlier chats changed {file}, newest first.', { file })
      : r.where === 'widened'
        ? tr('No earlier chats in this folder, so these are from every folder.')
        : r.where === 'here'
          ? tr('The latest chats in this folder, newest first.')
          : tr('The latest chats in every folder, newest first.')
  return (
    <div className="pc" data-testid="pc-recaps">
      <div className="pc-note">{note}</div>
      <ol className="pc-hits pc-recaps" aria-label={r.kind === 'file' ? tr('Chats that changed the file') : tr('Latest chats')}>
        {r.chats.map((c) => (
          <li key={c.id} className="pc-hit pc-recap">
            <MessagesSquare size={14} className="pc-hit-icon" aria-hidden />
            <div className="pc-hit-main">
              <div className="pc-hit-title">{c.title ?? tr('(untitled chat)')}</div>
              <PastChatMeta parts={[dayLabel(c.day, today), c.place ? pastPlace(c.place) : '', tn(c.messages, '{n} message', '{n} messages')]} {...(c.edits ? { edits: c.edits } : {})} {...(c.commandEdits ? { commandEdits: c.commandEdits } : {})} />
              {c.asked && (
                <div className="pc-recap-line">
                  <span className="pc-recap-k">{tr('Asked')}</span>
                  <span className="pc-recap-v">{c.asked}</span>
                </div>
              )}
              {c.done && <PastChatDone d={c.done} />}
              {c.outcome && (
                <div className="pc-recap-line">
                  <span className="pc-recap-k">{tr('Ended')}</span>
                  <span className="pc-recap-v">{c.outcome}</span>
                </div>
              )}
            </div>
            <PastChatOpenButton id={c.id} {...(c.title !== undefined ? { title: c.title } : {})} />
          </li>
        ))}
      </ol>
      {r.kind === 'file' && <div className="pc-foot">{tr('Edits and shell commands that clearly change files count (sed -i, mv, rm, > file, git checkout --), not other scripts. The file may have changed since.')}</div>}
    </div>
  )
}

/** the Open button only when the app can open chats (no bare id on the transcript head) */
function OpenIfAble({ id, title }: { id: string; title?: string }) {
  return useContext(PastChatOpenContext) ? <PastChatOpenButton id={id} {...(title !== undefined ? { title } : {})} /> : null
}

/** an earlier chat the agent opened — who said what, the steps taken, and where lines were left out */
export function PastChatTranscript({ r }: { r: PastChatReadView }) {
  const today = localDay()
  const gap = (n: number, at: 'before' | 'middle' | 'after' | 'not-remembered') => (at === 'not-remembered' ? tn(n, '{n} not-remembered message left out', '{n} not-remembered messages left out') : at === 'before' ? tn(n, '{n} earlier line left out', '{n} earlier lines left out') : at === 'after' ? tn(n, '{n} later line left out', '{n} later lines left out') : tn(n, '{n} line left out', '{n} lines left out'))
  return (
    <div className="pc" data-testid="pc-read">
      <div className="pc-note pc-read-head">
        <span>{[pastPlace(r.place), tr('started {day}', { day: dayLabel(r.started, today) }), r.last && r.last !== r.started ? tr('last {day}', { day: dayLabel(r.last, today) }) : '', tn(r.messages, '{n} message', '{n} messages')].filter(Boolean).join(' · ')}</span>
        <OpenIfAble id={r.id} {...(r.title !== undefined ? { title: r.title } : {})} />
      </div>
      {r.done && <PastChatDone d={r.done} />}
      {r.lines.length ? (
        <ol className="pc-lines" aria-label={tr('What was said')}>
          {r.lines.map((l, i) => {
            if ('gap' in l)
              return (
                <li key={i} className="pc-gap">
                  {gap(l.gap, l.at)}
                </li>
              )
            const u = splitUsed(l.text)
            return (
              <li key={i} className={`pc-line ${l.who}`}>
                <span className="pc-who">{l.who === 'user' ? tr('You:') : tr('Agent:')}</span>
                <div className="pc-said">
                  {u.text && <div className="pc-text">{u.text}</div>}
                  {u.used.length > 0 && (
                    <div className="pc-used">
                      {u.used.map((x, j) => (
                        <span key={j} className="pc-step mono">
                          {x}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="pc-note">{tr('Nothing was said in it yet.')}</div>
      )}
      <div className="pc-foot">{tr('For reference only: things may have changed since, so the agent checks the files before relying on it.')}</div>
    </div>
  )
}

/** WebSearch results as a list — titles open in the system browser */
export function WebResultList({ results }: { results: WebResultView[] }) {
  return (
    <ol className="web-results" aria-label={tr('Search results')} data-testid="web-results">
      {results.map((r) => (
        <li key={r.url} className="web-result">
          <span className="web-result-fav" aria-hidden>
            {r.site.slice(0, 1)}
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
              <a className="web-result-title" href={r.url} target="_blank" rel="noreferrer noopener" title={r.url}>
                {r.title}
              </a>
            </div>
            <div className="web-result-site">
              {r.site}
              {r.age ? ` · ${r.age}` : ''}
            </div>
          </div>
          {r.snippet && <div className="web-result-snippet">{r.snippet}</div>}
        </li>
      ))}
    </ol>
  )
}

/** an open page read — the page (title opens it in the system browser), how much came through, a note when it
 *  needs JavaScript or had nothing readable, then the text itself (without the model-facing header and fence) */
export function WebPageCard({ page: p }: { page: WebPageView }) {
  const size = p.empty ? undefined : p.from || p.to < p.chars ? tr('Showing {from}–{to} of {chars} characters', { from: p.from + 1, to: p.to, chars: p.chars }) : tr('{chars} characters read', { chars: charsLabel(p.chars) })
  const note = p.needsScript ? tr('This page builds its content with JavaScript, so little or nothing came through. Ask the agent to open it in the browser.') : p.empty ? tr('This page has no readable text. It may need JavaScript or a sign-in.') : undefined
  return (
    <div className="web-page" data-testid="web-page">
      <a className="web-page-head" href={p.url} target="_blank" rel="noreferrer noopener" title={p.url}>
        <span className="web-result-fav" aria-hidden>
          {p.site.slice(0, 1)}
        </span>
        <span className="web-page-t">
          <span className="web-page-title">{p.title ?? tr('(untitled page)')}</span>
          <span className="web-result-site">
            {p.site}
            {size ? ` · ${size}` : ''}
          </span>
        </span>
        <ExternalLink size={13} className="web-page-ext" aria-hidden />
      </a>
      {note && (
        <div className="web-page-note" role="note">
          <TriangleAlert size={14} aria-hidden />
          <span>{note}</span>
        </div>
      )}
      {p.text && <pre className="out web-page-text">{clip(p.text)}</pre>}
    </div>
  )
}

export function ExploreGroup({ items, cwd }: { items: ToolItem[]; cwd?: string }) {
  const [open, setOpen] = useState(false)
  const running = items.some((t) => t.status === 'running')
  return (
    <div className={`trow explore ${open ? 'open' : ''}`}>
      <button className="trow-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="trow-icon">{running ? <Spinner /> : <BookOpen size={14} />}</span>
        <span className="trow-verb">{exploreSummary(items)}</span>
        {!open && (
          <span className="trow-arg mono faint">
            {[...new Set(items.map((t) => (t.name === 'Read' ? baseName(rel(t.input?.file_path, cwd)) : toolArg(t.name, t.input, cwd))))].slice(0, 4).join(', ')}
          </span>
        )}
        <span className="grow" />
        <ChevronRight size={14} className="chev" />
      </button>
      <Collapse open={open}>
        <div className="explore-list">
          {items.map((t) => (
            <ToolRow key={t.id} t={t} cwd={cwd} nested />
          ))}
        </div>
      </Collapse>
    </div>
  )
}

export function TodoRow({ t, onOpen }: { t: ToolItem; onOpen?: () => void }) {
  const todos: { status: string; content: string }[] = t.input?.todos ?? []
  const done = todos.filter((x) => x.status === 'completed').length
  const cur = todos.find((x) => x.status === 'in_progress')
  return (
    <div className="trow">
      <button className="trow-head" onClick={onOpen}>
        <span className="trow-icon">
          <ListChecks size={14} />
        </span>
        <span className="trow-verb">{tr('Updated plan')}</span>
        <span className="trow-arg faint">
          {tr('{done}/{total} done', { done, total: todos.length })}{cur ? ` · ${maskText(cur.content)}` : ''}
        </span>
        <span className="grow" />
        <ChevronRight size={14} className="chev" />
      </button>
    </div>
  )
}

export function Thinking({ item }: { item: Extract<ChatItem, { kind: 'reasoning' }> }) {
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  const bodySnap = useRef('')
  if (open) bodySnap.current = item.text
  useEffect(() => {
    if (open) return
    const id = setTimeout(() => {
      bodySnap.current = ''
    }, 300)
    return () => clearTimeout(id)
  }, [open])
  useEffect(() => {
    if (!item.streaming) return
    const t = setInterval(() => tick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [item.streaming])
  const secs = item.ms != null ? Math.max(1, Math.round(item.ms / 1000)) : item.startedAt ? Math.max(1, Math.round((Date.now() - item.startedAt) / 1000)) : undefined
  const label = item.streaming ? tr('Thinking') : secs ? tr('Thought for {secs}s', { secs }) : tr('Thought')
  const tail = !open && item.streaming ? thinkingTailPeek(item.text, 220) : ''
  return (
    <div className={`thinking ${item.streaming ? 'live' : ''} ${open ? 'open' : ''}`}>
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Brain size={14} />
        <span className={item.streaming ? 'shimmer' : ''}>{label}</span>
        <ChevronRight size={14} className="chev" />
      </button>
      <Collapse open={open}>
        {(open || bodySnap.current) && <div className="thinking-body">{open ? item.text : bodySnap.current}</div>}
      </Collapse>
      {tail && <div className="thinking-peek">{tail}</div>}
    </div>
  )
}

function SensitiveGlyph({ category }: { category: string }) {
  const I = { payment: CreditCard, send: Send, login: KeyRound, account: UserCog, delete: Trash2 }[category] ?? ShieldAlert
  return <I size={15} aria-hidden />
}

/** Approval controls docked inside the card they gate, so the diff/command is shown exactly once. */
export function ApprovalBar({ t, onAnswer, replacing }: { t: ToolItem; replacing?: boolean; onAnswer: (d: Decision, message?: string, scope?: AlwaysScope) => void | Promise<boolean | void> }) {
  const [denying, setDenying] = useState(false)
  // a quick second Enter / click used to approve the NEXT card (it takes the focus where this one was).
  // Fresh cards ignore presses for a moment, and an answered card locks its buttons until the server confirms.
  const shownAt = useRef(Date.now())
  const armLeft = useRef(approvalArmLeft(Date.now(), shownAt.current, approvalClock.lastAnsweredAt()))
  const [arming, setArming] = useState(armLeft.current > 0)
  const [heldBack, setHeldBack] = useState(false)
  const [sent, setSent] = useState<Decision | null>(null)
  const sentRef = useRef<Decision | null>(null)
  useEffect(() => {
    const left = approvalArmLeft(Date.now(), shownAt.current, approvalClock.lastAnsweredAt())
    if (left <= 0) return setArming(false)
    const id = setTimeout(() => setArming(false), left)
    return () => clearTimeout(id)
  }, [])
  useEffect(() => {
    if (!heldBack) return
    const id = setTimeout(() => setHeldBack(false), 2600)
    return () => clearTimeout(id)
  }, [heldBack])
  /** every answer goes through here: arm window + one answer per card */
  const send = (d: Decision, message?: string, go: () => void | Promise<boolean | void> = () => onAnswer(d, message)) => {
    if (sentRef.current) return
    if (d !== 'deny' && !approvalPressAllowed(Date.now(), shownAt.current, approvalClock.lastAnsweredAt())) {
      setHeldBack(true)
      return
    }
    approvalClock.answered()
    sentRef.current = d
    setSent(d)
    setHeldBack(false)
    void Promise.resolve(go()).then(
      (ok) => {
        if (ok === false) {
          sentRef.current = null
          setSent(null)
        }
      },
      () => {
        sentRef.current = null
        setSent(null)
      },
    )
  }
  const sendRef = useRef(send)
  sendRef.current = send
  const [reason, setReason] = useState('')
  const primary = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // whether "always" is offered (and which kind) is core's `alwaysOffer`
  const offer = alwaysOffer(t.permission)
  const rule = offer?.kind === 'rule' ? offer.rule : undefined
  // leaving the OS sandbox is approved one call at a time, unless core offers a rule for this kind of
  // command (never for dangerous ones): then "always" saves it where the user picks
  const escalation = isEscalation(t)
  const outsideRule = offer?.kind === 'outside' ? offer.rule : undefined
  const [scope, setScopeState] = useState<AlwaysScope>(lastAlwaysScope)
  const setScope = (s: AlwaysScope) => {
    lastAlwaysScope = s
    setScopeState(s)
  }
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const alwaysOutside = () => send('approve_always', undefined, () => onAnswer('approve_always', undefined, scopeRef.current))
  // paying, sending, signing in… on a real site: asked every time, even in Auto
  const sens = sensitiveOf(t)
  // core's built-in safety checks (sudo, rm -rf, secret files, writes outside the project) ask every time; rules can't skip them, so no "always"
  const safety = !escalation && !sens && (!!t.permission?.safety || isSafetyReason(t.permission?.reason))
  const draft = draftHasPreview(t.permission?.draft) ? t.permission!.draft! : undefined
  // "don't ask again for posting on this site" (never for payments)
  const trustSite = useContext(TrustSiteContext)
  const replay = t.permission?.reason?.startsWith(REPLAY_WARNING)
  const trustable = !replay && !!trustSite && canTrustSite(sens)
  const [trust, setTrust] = useState(false)
  const trustRef = useRef(false)
  trustRef.current = trust && trustable
  const approveOnce = () =>
    send('approve', undefined, () => {
      if (trustRef.current && sens?.site && trustSite) return trustSite(sens.site, sens.category).catch(() => undefined).then(() => onAnswer('approve'))
      return onAnswer('approve')
    })
  const approveRef = useRef(approveOnce)
  approveRef.current = approveOnce
  const alwaysRef = useRef(alwaysOutside)
  alwaysRef.current = alwaysOutside
  useEffect(() => {
    primary.current?.focus({ preventScroll: true })
    primary.current?.closest('.card')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  useEffect(() => {
    if (denying) input.current?.focus()
  }, [denying])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el === input.current) return
      if ((el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && (el as HTMLInputElement).value) return
      if (document.querySelector('.overlay')) return
      // parallel sub-agents can wait on several approvals at once: the keys answer the first one only
      if (document.querySelector('.approval') !== root.current) return
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        if ((e.metaKey || e.ctrlKey) && outsideRule) alwaysRef.current()
        else if ((e.metaKey || e.ctrlKey) && rule) sendRef.current('approve_always')
        else approveRef.current()
      } else if (e.key === 'Escape' && !denying && !sentRef.current) {
        e.preventDefault()
        setDenying(true)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onAnswer, denying, escalation, safety, outsideRule, rule])
  const zh = getLocale() === 'zh-CN'
  const what = t.name === 'OfficeGraphic' ? zh ? '允许用 Inkscape 导出 PNG 图表吗？' : 'Export a PNG chart with Inkscape?' :
    t.name === 'OfficeSlides' ? zh ? '允许导出 PowerPoint 并用 LibreOffice 验证吗？' : 'Export PowerPoint and verify with LibreOffice?' :
    t.name === 'BrowserOpen' ? zh ? '允许浏览器查看此网页吗？' : 'Open this page in the browser?' :
    t.name === 'BrowserFollow' ? zh ? '允许打开这个同站链接吗？' : 'Follow this link on the same site?' :
    t.name === 'OfficePDF' && workPath(t.input?.file_path).endsWith('.xlsx') ? zh ? '允许用 LibreOffice Calc 将工作簿转为 PDF 吗？' : 'Convert this workbook to PDF with LibreOffice Calc?' :
    t.name === 'OfficePDF' && t.input?.name ? zh ? '允许用 LibreOffice 导出 PDF 吗？' : 'Export a PDF with LibreOffice?' :
    t.name === 'OfficePDF' ? zh ? '允许用 LibreOffice 转为 PDF 吗？' : 'Convert to PDF with LibreOffice?' :
    t.name === 'BrowserInspect' ? zh ? '允许浏览器检查本地网页吗？' : 'Inspect a local page in the browser?' :
    t.name === 'OfficeExport' ? zh ? '允许导出这些文件吗？' : 'Export these files?' :
    t.name === 'WebSearch' ? zh ? '允许发送这些搜索词吗？' : 'Send this search query?' :
    t.name === 'WorkTeam' ? zh ? '开始综合任务吗？' : 'Start this general task?' :
    t.name === 'AnalyzeTable' ? zh ? '允许核算这份数据吗？' : 'Analyze this table?' :
    t.name === 'Bash' ? tr('Run this command?') : t.name === 'Edit' ? tr('Apply this edit?') : t.name === 'Write' ? replacing ? tr('Replace the contents of this file?') : tr('Write this file?') : t.name === 'RenameSymbol' ? tr('Rename across these files?') : t.name === 'MoveFile' ? tr('Move this and update imports?') : t.name === 'WebFetch' ? tr('Read this web page?') : tr('Allow {tool}?', { tool: mcpParts(t.name)?.tool ?? t.name })
  return (
    <div ref={root} className={`approval ${escalation ? 'escalation' : ''}${safety ? ' safety' : ''}${arming ? ' arming' : ''}${sent ? ' sent' : ''}`} aria-busy={sent ? true : undefined} role="group" aria-label={sens ? tr('Approval required: sensitive action on a website') : escalation ? tr('Approval required: run outside the sandbox') : draft ? tr('Approval required: review outbound draft') : tr('Approval required')}>
      {replay && (sens || escalation || draft) && <div className="approval-safety-reason" role="alert">{tr(REPLAY_WARNING)}</div>}
      {denying ? (
        <form
          className="approval-row"
          onSubmit={(e) => {
            e.preventDefault()
            send('deny', reason.trim() || undefined)
          }}
        >
          <input
            ref={input}
            className="field grow"
            placeholder={tr('Tell the agent what to do instead (optional)')}
            value={reason}
            maxLength={DENY_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setDenying(false)
                primary.current?.focus()
              }
            }}
            aria-label={tr('Reason for denying')}
          />
          <button type="submit" className="btn danger" disabled={!!sent}>
            {sent === 'deny' ? tr('Denying…') : tr('Deny')} <Kbd>↵</Kbd>
          </button>
          <button type="button" className="btn ghost" onClick={() => setDenying(false)} disabled={!!sent}>
            {tr('Back')} <Kbd>Esc</Kbd>
          </button>
        </form>
      ) : sens ? (
        <div className="approval-esc approval-sensitive">
          <div className="approval-esc-head">
            <SensitiveGlyph category={sens.category} />
            <span className="approval-title">{sensitiveTitle(sens.category)}</span>
            <span className="esc-tag">{tr('Sensitive · asked every time, even in Auto')}</span>
          </div>
          <blockquote className="approval-esc-why">
            <span className="faint xsmall">{tr('The agent wants to')}</span>
            {sensitiveReason(sens)}
          </blockquote>
          <div className="approval-row">
            {trustable && sens?.site ? (
              <label className="approval-trust xsmall" title={tr('Saved in your settings. Remove it any time under Connectors → Browser.')}>
                <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} data-testid="sensitive-trust" />
                <span>{tr('Don’t ask again for {kind} on {site}', { kind: sensitiveKind(sens.category), site: sens.site })}</span>
              </label>
            ) : (
              <span className="faint xsmall">{sens?.category === 'payment' ? tr('Check the page first. Payments always ask — on every site.') : tr('Check the page first. There is no “always” for this.')}</span>
            )}
            <span className="approval-acts">
              <button className="btn ghost" onClick={() => setDenying(true)} disabled={!!sent}>
                {tr('Don’t')} <Kbd>Esc</Kbd>
              </button>
              <button ref={primary} className="btn danger" onClick={approveOnce} data-testid="sensitive-allow" disabled={!!sent}>
                {sent ? tr('Allowing…') : tr('Allow once')} <Kbd>↵</Kbd>
              </button>
            </span>
          </div>
        </div>
      ) : escalation ? (
        <div className="approval-esc">
          <div className="approval-esc-head">
            <ShieldOff size={15} aria-hidden />
            <span className="approval-title">{tr('Run outside the sandbox?')}</span>
            <span className="esc-tag">{outsideRule ? tr('No sandbox · network on') : tr('No sandbox · network on · asked every time')}</span>
          </div>
          <blockquote className="approval-esc-why">
            <span className="faint xsmall">{tr('The agent says')}</span>
            {outsideSandboxReason(t)}
          </blockquote>
          {outsideRule ? (
            <div className="approval-row approval-always" data-testid="outside-always">
              <span className="approval-always-what xsmall">
                <span className="faint">{tr('“Always allow” saves')}</span> <code title={tr('Like commands run outside the sandbox without asking. Dangerous ones (sudo, rm -rf, curl | sh…) still ask every time.')}>{outsideRule}</code>
              </span>
              <label className="approval-always-scope xsmall">
                <span className="faint">{tr('for')}</span>
                <select className="field sm" value={scope} onChange={(e) => setScope(e.target.value as AlwaysScope)} disabled={!!sent} aria-label={tr('Where to keep the rule')} data-testid="outside-always-scope">
                  {ALWAYS_SCOPES.map((s) => (
                    <option key={s} value={s}>
                      {alwaysScopeLabel(s)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          <div className="approval-row">
            <span className="faint xsmall">{outsideRule ? tr('Runs with your full access. Dangerous commands always ask, even with a rule.') : tr('This one command gets your full access. Dangerous commands have no “always”.')}</span>
            <span className="approval-acts">
              <button className="btn ghost" onClick={() => setDenying(true)} disabled={!!sent}>
                {tr('Deny')} <Kbd>Esc</Kbd>
              </button>
              {outsideRule ? (
                <button className="btn" onClick={alwaysOutside} disabled={!!sent} data-testid="outside-always-allow" title={tr('Saves {rule}. See or remove it in Settings → Permissions.', { rule: outsideRule })}>
                  {sent === 'approve_always' ? tr('Allowing…') : tr('Always allow this kind')} <Kbd>{`${modKey()}↵`}</Kbd>
                </button>
              ) : null}
              <button ref={primary} className="btn danger" onClick={() => send('approve')} disabled={!!sent}>
                {sent ? tr('Allowing…') : tr('Allow once')} <Kbd>↵</Kbd>
              </button>
            </span>
          </div>
        </div>
      ) : draft ? (
        <div className="approval-safety approval-draft" data-testid="approval-draft">
          <OutboundDraftBody draft={draft} />
          <div className="approval-row">
            <span className="approval-acts">
              <button className="btn ghost danger-text" onClick={() => setDenying(true)} disabled={!!sent} data-testid="draft-cancel">
                {tr('Cancel')} <Kbd>Esc</Kbd>
              </button>
              <button
                className="btn"
                disabled={!!sent}
                data-testid="draft-edit"
                onClick={() => send('deny', DRAFT_EDIT_DENY)}
                title={tr('Denies this send and tells the agent to revise the draft')}
              >
                {tr('Edit in composer')}
              </button>
              <button ref={primary} className="btn primary" onClick={() => send('approve')} disabled={!!sent} data-testid="draft-send">
                {sent === 'approve' ? tr('Sending…') : tr('Send')} <Kbd>↵</Kbd>
              </button>
            </span>
          </div>
        </div>
      ) : safety ? (
        <div className="approval-safety" data-testid="approval-safety">
          <div className="approval-row">
            <div className="approval-q">
              <ShieldAlert size={15} className="approval-safety-icon" aria-hidden />
              <span className="approval-title">{what}</span>
              <span className="safety-tag">{tr('Safety check')}</span>
            </div>
            <span className="approval-acts">
              <button className="btn ghost danger-text" onClick={() => setDenying(true)} disabled={!!sent}>
                {tr('Deny')} <Kbd>Esc</Kbd>
              </button>
              <button ref={primary} className="btn primary" onClick={() => send('approve')} disabled={!!sent} data-testid="safety-allow">
                {sent ? tr('Allowing…') : tr('Allow once')} <Kbd>↵</Kbd>
              </button>
            </span>
          </div>
          <div className="approval-safety-why">
            <span className="approval-safety-reason">{permReason(t.permission?.reason ?? '')}</span>
            <span className="faint xsmall">{tr('Asked every time, even in Auto. Rules can’t turn this check off, so there is no “always”.')}</span>
          </div>
        </div>
      ) : (
        <div className="approval-row">
          <div className="approval-q">
            <span className="pulse" />
            <span className="approval-title">{what}</span>
            {t.permission?.reason && <span className="approval-why">{permReason(t.permission.reason)}</span>}
            {t.permission?.review && <div className="perm-note review" data-testid="perm-review-ask">{tr('Auto-review still asks you: {why}', { why: t.permission.review })}</div>}
          </div>
          {/* the buttons wrap as one group (in a narrow window "Allow once" used to drop onto its own line) */}
          <span className="approval-acts">
            <button className="btn ghost danger-text" onClick={() => setDenying(true)} disabled={!!sent}>
              {tr('Deny')} <Kbd>Esc</Kbd>
            </button>
            {rule ? (
              <button className="btn" onClick={() => send('approve_always')} disabled={!!sent} title={tr('Adds the rule {rule} for this session', { rule })}>
                {sent === 'approve_always' ? tr('Allowing…') : tr('Always allow')} <Kbd>{`${modKey()}↵`}</Kbd>
              </button>
            ) : null}
            <button ref={primary} className="btn primary" onClick={() => send('approve')} disabled={!!sent}>
              {sent === 'approve' ? tr('Allowing…') : tr('Allow once')} <Kbd>↵</Kbd>
            </button>
          </span>
        </div>
      )}
      {arming && !sent && <span className="approval-arm" style={{ animationDuration: `${armLeft.current}ms` }} aria-hidden />}
      {heldBack && !sent && (
        <div className="approval-held xsmall" role="status" data-testid="approval-held">
          {tr('Held back a quick second press — read this one first')}
        </div>
      )}
    </div>
  )
}

const looksLikeDiff = (s?: string) => !!s && /^\s{0,3}\d+ [+-] /m.test(s)

export function Card({ icon, title, meta, actions, children, tone, collapsed, onToggle, toolId }: { icon: ReactNode; title: ReactNode; meta?: ReactNode; actions?: ReactNode; children?: ReactNode; tone?: string; collapsed?: boolean; onToggle?: () => void; toolId?: string }) {
  return (
    <div className={`card ${tone ?? ''} ${collapsed ? 'collapsed' : ''}`} {...(toolId ? { 'data-tool-id': toolId } : {})}>
      <div className="card-head">
        <button className="card-title" onClick={onToggle} aria-expanded={!collapsed}>
          <span className="trow-icon">{icon}</span>
          {title}
          {meta}
        </button>
        <span className="grow" />
        {actions}
        {onToggle && (
          <button className="icon-btn sm" onClick={onToggle} aria-label={collapsed ? tr('Expand') : tr('Collapse')}>
            <ChevronRight size={14} className={`chev ${collapsed ? '' : 'rot'}`} />
          </button>
        )}
      </div>
      <Collapse open={!collapsed}>{children}</Collapse>
    </div>
  )
}

/** scroll to a tool card (its problem list when it has one) and flash it; also a tool row (opened first) */
export function jumpToToolCard(id: string, part: 'diag' | 'card' = 'card') {
  const card = document.querySelector<HTMLElement>(`.card[data-tool-id="${CSS.escape(id)}"], .trow[data-tool-id="${CSS.escape(id)}"]`)
  if (!card) return
  const go = () => {
    const el = (part === 'diag' && card.querySelector<HTMLElement>('[data-testid=auto-diag]')) || card
    el.scrollIntoView({ behavior: 'smooth', block: part === 'diag' ? 'nearest' : 'center' })
    el.classList.remove('find-flash')
    void el.offsetWidth
    el.classList.add('find-flash')
    setTimeout(() => el.classList.remove('find-flash'), 1400)
  }
  const head = card.classList.contains('trow') && !card.classList.contains('open') ? card.querySelector<HTMLButtonElement>(':scope > .trow-head') : null
  if (head && !head.disabled) {
    head.click()
    // the row's body mounts on the next render
    setTimeout(go, 60)
  } else go()
}

const fileName = (p?: string) => (p ? p.slice(p.replace(/\\/g, '/').lastIndexOf('/') + 1) : '')

/** an earlier edit of a batched step — what the step's check (on its last edit) found in this file */
function StepDiagNote({ step, cwd, clip }: { step: StepDiagLink; cwd?: string; clip: (s: string) => string }) {
  const last = fileName(step.checkPath)
  const jump = (
    <button type="button" className="sym-btn" data-testid="step-diag-jump" onClick={() => jumpToToolCard(step.checkId, 'diag')} title={tr("Show the step's check on its last edit")}>
      <CornerRightDown size={11} aria-hidden /> {tr('See all problems')}
    </button>
  )
  if (step.file && !step.later) {
    const c = fileCounts(step.file)
    const counts = [c.errors ? tn(c.errors, '{n} error', '{n} errors') : '', c.warnings ? tn(c.warnings, '{n} warning', '{n} warnings') : ''].filter(Boolean).join(', ')
    const head = last ? tr("Checked after the step's last edit ({file}): {counts} in this file", { file: last, counts }) : tr("Checked after the step's last edit: {counts} in this file", { counts })
    return <AutoDiagStrip diag={step.diag} only={[step.file]} head={head} extra={jump} testId="step-diag" className="step-diag" {...(cwd ? { cwd } : {})} clip={clip} />
  }
  const text = step.later
    ? tr('This file was changed again later in this step; its problems are listed on that edit.')
    : !step.parsed
      ? last ? tr("Checked together with the step's last edit ({file}).", { file: last }) : tr("Checked together with the step's last edit.")
      : last ? tr("Checked after the step's last edit ({file}): no new problems in this file.", { file: last }) : tr("Checked after the step's last edit: no new problems in this file.")
  return (
    <div className={`step-diag-line ${step.parsed && !step.later && !step.file ? 'clean' : ''}`} role="note" data-testid="step-diag">
      {step.parsed && !step.later && !step.file ? <ShieldCheck size={13} aria-hidden /> : <ShieldAlert size={13} aria-hidden />}
      <span className="grow">{text}</span>
      {jump}
    </div>
  )
}

export function EditCard({ t, cwd, mode, setMode, onAnswer, step }: { t: ToolItem; cwd?: string; mode: DiffMode; setMode: (m: DiffMode) => void; onAnswer?: (d: Decision, m?: string) => void; /** this edit was checked later, with the step's last edit */ step?: StepDiagLink; }) {
  const fold = useFold()
  const awaiting = t.status === 'awaiting'
  const beside = useContext(CanvasBesideChat)
  const [manual, setManual] = useState<{ status: ToolItem['status']; collapsed: boolean }>()
  // language-server errors appended after the edit are shown in their own strip, not as diff lines
  const { body: output, diag } = splitAutoDiagnostics(t.output)
  const compact = beside && !diag && !step && !t.hooks?.length && !t.permission?.outsideSandbox &&
    t.status === 'done' && t.output !== undefined && !t.isError
  const collapsed = manual && (!fold || manual.status === t.status) ? manual.collapsed : compact
  const src = looksLikeDiff(output) ? output!.replace(/^Edited /, '') : looksLikeDiff(t.preview) ? t.preview : undefined
  const { lines } = src ? parseDiff(src) : { lines: [] }
  const { adds, dels } = diffStat(lines)
  const path = toolArg(t.name, t.input, cwd)
  const { dir, base } = splitDirBase(path)
  const peek = useContext(PeekCtx)
  // the added lines are where the change landed: open at the first, step through the rest
  const added = [...new Set(lines.filter((l) => l.sign === '+' && l.n).map((l) => Number(l.n)))]
  const firstLine = added[0]
  // a line number in the diff opens the file at that line (a removed line → where it was)
  const peekPath = t.input?.file_path ?? path
  // the edited file's language-server problems mark their rows in the diff
  const diagFiles = useMemo(() => parseAutoDiag(diag?.text), [diag?.text])
  // an earlier edit of a batched step takes its file's problems from the step's check (unless a later edit moved the lines)
  const stepFile = !diag && step && !step.later ? step.file : undefined
  const byLine = useMemo(() => problemsByLine(stepFile ?? diagFiles?.find((f) => sameFile(f.path, peekPath, cwd))), [stepFile, diagFiles, peekPath, cwd])
  const stepCounts = stepFile ? fileCounts(stepFile) : undefined
  const checkEdits = useContext(StepEditsCtx)
  const editLinks = useMemo(() => (diag?.earlier ? checkEdits?.(t.id) : undefined), [diag?.earlier, checkEdits, t.id])
  const interact = useMemo((): DiffInteract | undefined => {
    const onPeek = peek && peekPath && !awaiting && t.status !== 'error' ? (i: number) => { const line = diffPeekLine(lines, i); if (line) peek.open({ path: peekPath, line, marks: added, markLabel: tr('changed line') }) } : undefined
    const problem = byLine.size
      ? (l: DiffLine) => {
          const p = diffRowProblems(l, byLine)
          return p && { sev: p.sev, title: p.problems.map((x) => `${x.sev === 'error' ? tr('Error') : tr('Warning')}${x.code ? ` ${x.code}` : ''}: ${x.message}`).join('\n') }
        }
      : undefined
    return onPeek || problem ? { ...(onPeek ? { onPeek } : {}), ...(problem ? { problem } : {}) } : undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek, peekPath, awaiting, t.status, src, byLine])
  return (
    <Card
      tone={awaiting ? 'awaiting' : t.status}
      collapsed={collapsed && !(fold && awaiting)}
      onToggle={fold && awaiting ? undefined : () => setManual({ status: t.status, collapsed: !collapsed })}
      toolId={t.id}
      icon={t.status === 'running' ? <Spinner /> : toolIcon(t.name)}
      title={
        <span className="file-title mono">
          <span className="faint">{dir}</span>
          {base}
        </span>
      }
      meta={
        <>
          {lines.length > 0 && (
            <span className="stat mono">
              <span className="add">+{adds}</span> <span className="del">−{dels}</span>
            </span>
          )}
          {diag && (
            <span className={`pill ${diag.count || !diag.warnings ? 'err-pill' : 'warn-pill'}`} title={diag.head}>
              {diag.count || !diag.warnings ? <CircleAlert size={11} aria-hidden /> : <TriangleAlert size={11} aria-hidden />} {autoDiagnosticsOutcome(diag.head)}
            </span>
          )}
          {!diag && step && (stepCounts ? (
            <span className={`pill ${stepCounts.errors || !stepCounts.warnings ? 'err-pill' : 'warn-pill'}`} data-testid="step-diag-pill" title={tr("Found when the step's edits were checked after its last edit")}>
              {stepCounts.errors || !stepCounts.warnings ? <CircleAlert size={11} aria-hidden /> : <TriangleAlert size={11} aria-hidden />} {[stepCounts.errors ? tn(stepCounts.errors, '{n} error', '{n} errors') : '', stepCounts.warnings ? tn(stepCounts.warnings, '{n} warning', '{n} warnings') : ''].filter(Boolean).join(', ')}
            </span>
          ) : step.parsed && !step.later && !step.file ? (
            <span className="pill ok-pill" data-testid="step-diag-pill" title={tr("Checked after the step's last edit: no new problems in this file.")}>
              <ShieldCheck size={11} aria-hidden /> {tr('Checked')}
            </span>
          ) : null)}
          {t.status === 'denied' && lines.length > 0 && <span className="pill not-applied">{tr(t.name === 'Write' ? 'Not written' : 'Not applied')}</span>}
          {!awaiting && <StatusMark t={t} />}
          {fold && <FoldToolMark t={t} />}
        </>
      }
      actions={
        <>
        {!awaiting && t.status === 'done' && <StepRewindButton id={t.id} />}
        {peek && path && !awaiting && t.status !== 'error' && (
          <button className="icon-btn sm" onClick={(e) => (e.stopPropagation(), peek.open({ path: t.input?.file_path ?? path, ...(firstLine ? { line: firstLine, marks: added } : {}), markLabel: tr('changed line') }))} aria-label={tr('Peek file')} title={tr('Open the file read-only')}>
            <FileSearch size={13} />
          </button>
        )}
        {lines.length > 0 && !collapsed && (
          <div className="seg" role="radiogroup" aria-label={tr('Diff layout')}>
            <button role="radio" aria-checked={mode === 'unified'} className={mode === 'unified' ? 'on' : ''} onClick={() => setMode('unified')} title={tr('Unified')}>
              <Rows3 size={13} />
            </button>
            <button role="radio" aria-checked={mode === 'split'} className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')} title={tr('Side by side')}>
              <Columns2 size={13} />
            </button>
          </div>
        )}
        </>
      }
    >
      {lines.length > 0 ? (
        <div className={t.status === 'denied' ? 'diff-not-applied' : undefined}>
          <Diff lines={lines} file={path} mode={mode} interact={interact} />
        </div>
      ) : output && !isUserDenial(t) ? (
        <LinkedOutput className={`out pad ${t.isError ? 'err' : ''}`} text={clip(localizeToolOutput(output, t.name))} tool={t.name} cwd={cwd} />
      ) : null}
      {fold && !awaiting && <FoldToolTrace t={t} />}
      {diag && <AutoDiagStrip diag={diag} {...(cwd ? { cwd } : {})} clip={clip} {...(editLinks?.size ? { editLinks, onEditLink: (id: string) => jumpToToolCard(id) } : {})} />}
      {!diag && step && t.status === 'done' && <StepDiagNote step={step} {...(cwd ? { cwd } : {})} clip={clip} />}
      <HookChips hooks={t.hooks} card />
      <PermNote t={t} />
      {awaiting && onAnswer && <ApprovalBar key={t.permission?.requestId} t={t} replacing={dels > 0} onAnswer={onAnswer} />}
    </Card>
  )
}

/** Shell command card: shown when a command needs approval, failed, or the user expands it. */
export function CommandCard({ t, onAnswer, jobs }: { t: ToolItem; onAnswer?: (d: Decision, m?: string) => void; jobs?: JobInfo[] }) {
  const awaiting = t.status === 'awaiting'
  const fold = useFold()
  const beside = useContext(CanvasBesideChat)
  const [manual, setManual] = useState<{ status: ToolItem['status']; collapsed: boolean }>()
  const cmd = String(t.input?.command ?? t.preview ?? '')
  const bg = !!t.input?.run_in_background
  const parsed = bg ? parseBackgroundResult(t.output) : undefined
  const job = parsed?.id ? jobs?.find((j) => j.id === parsed.id) : undefined
  const out = parsed ? parsed.body : (t.output ?? (fold && t.status === 'running' ? t.live?.text : undefined) ?? '')
  const live = job && jobStatus(job)
  const outside = isEscalation(t)
  // A failure after a manually folded live command needs to come back into view.
  // Keep requests, sandbox exceptions, failures and hook decisions in view.
  const compact = fold && !bg && !outside && !t.hooks?.length && !t.permission?.sensitive && !t.permission?.safety &&
    (((!t.permission || beside) && t.status === 'done' && t.output !== undefined && !t.isError) || (beside && t.status === 'running'))
  const collapsed = manual && (!fold || manual.status === t.status) ? manual.collapsed : compact
  return (
    <Card
      toolId={fold ? t.id : undefined}
      tone={awaiting ? (outside ? 'awaiting escalation' : 'awaiting') : t.status}
      collapsed={collapsed && !awaiting}
      onToggle={awaiting ? undefined : () => setManual({ status: t.status, collapsed: !collapsed })}
      icon={t.status === 'running' ? <Spinner /> : <SquareTerminal size={14} />}
      title={
        fold && collapsed && !awaiting && !bg && !outside && cmd ? (
          <span className="fold-tool-command mono">{maskCommand(cmd)}</span>
        ) : <span className="trow-verb">
          {awaiting ? (bg ? tr('Background command') : tr('Command')) : bg ? (t.status === 'running' ? tr('Starting in background') : parsed?.ended ? tr('Background job ended') : tr('Started in background')) : verb(t)}
          {bg && parsed?.id && <span className="bg-badge mono">{parsed.id}</span>}
          {outside && (
            <span className="esc-badge" title={tr('This command ran (or asked to run) without the OS sandbox')}>
              <ShieldOff size={11} aria-hidden /> {tr('outside the sandbox')}
            </span>
          )}
        </span>
      }
      meta={
        <>
          {fold && (awaiting || !bg) && <FoldToolMark t={t} />}
          {!awaiting && (live ? (
            <span className={`st job-st ${live.tone}`}>
              <span className={`job-dot ${live.tone}`} aria-hidden /> {live.label}
            </span>
          ) : fold && t.status === 'running' ? null : (
            <StatusMark t={t} />
          ))}
        </>
      }
      actions={<CopyButton text={cmd} label={tr('Copy command')} />}
    >
      <div className="term">
        <div className="term-cmd mono">
          <span className="prompt">$</span>
          <span>{maskCommand(cmd)}</span>
        </div>
        {out && t.permission?.decision !== 'deny_hook' && !isUserDenial(t) && <LinkedOutput className={`term-out ${t.isError ? 'err' : ''}`} text={clip(maskCommand(localizeToolOutput(out, t.name)))} tool={t.name} />}
      </div>
      {fold && !awaiting && <FoldToolTrace t={t} />}
      <HookChips hooks={t.hooks} card />
      <PermNote t={t} />
      {awaiting && onAnswer && <ApprovalBar key={t.permission?.requestId} t={t} onAnswer={onAnswer} />}
    </Card>
  )
}

/** what the approval card's title names next to “Wants to …” */
export function approvalArg(t: Pick<ToolItem, 'name' | 'input' | 'preview'>, cwd?: string): string {
  if (t.name === 'BrowserFollow' && t.preview) return shortUrl(maskText(t.preview.split('\n', 1)[0]!))
  return toolArg(t.name, t.input, cwd)
}

/** Generic approval card for other tools (MCP, web…). */
export function GenericApproval({ t, cwd, onAnswer }: { t: ToolItem; cwd?: string; onAnswer: (d: Decision, m?: string) => void }) {
  const fold = useFold()
  // the title says what is about to happen, not the done verb
  const split = (fold || t.input?.adaptive === true) && t.name === 'Split' && Array.isArray(t.input?.tasks)
  const work = workApproval(t, getLocale() === 'zh-CN')
  const arg = split || mcpParts(t.name) ? '' : approvalArg(t, cwd)
  // a MoveFile / RenameSymbol preview shows the files it would touch as a tree
  const fileOps = (t.name === 'MoveFile' || t.name === 'RenameSymbol') && t.preview != null ? parseFileOpsOutput(t.name, t.preview) : undefined
  return (
    <Card
      toolId={fold ? t.id : undefined}
      meta={fold && <FoldToolMark t={t} />}
      tone={isEscalation(t) ? 'awaiting escalation' : 'awaiting'}
      icon={toolIcon(t.name)}
      title={
        <span className="approval-title">
          <span className="trow-verb">{split ? displayTarget(t, []) : verb(t)}</span>
          {arg && <span className="trow-arg mono" title={arg}>{arg}</span>}
        </span>
      }
    >
      {work ? <pre className={t.name === 'BrowserOpen' || t.name === 'BrowserFollow' ? 'out pad wt-address' : 'out pad'} data-testid="work-approval">{work}</pre> : (split || (fold && t.name === 'Split')) ? <SplitBrief item={t} /> : fileOps ? <FileOpsCard v={fileOps} raw={t.preview ?? ''} awaiting inCard {...(cwd ? { cwd } : {})} /> : <pre className="out pad">{fold ? foldPreview(t) : t.preview != null ? t.preview : JSON.stringify(t.input, null, 2)}</pre>}
      <ApprovalBar key={t.permission?.requestId} t={t} onAnswer={onAnswer} />
    </Card>
  )
}
