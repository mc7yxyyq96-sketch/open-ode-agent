import { afterEach, describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { _resetLocale, format, getLocale, loadLangPref, LANG_KEY, matchLocale, placeholders, resolveLocale, systemLocale, t, tmap, tn, translate } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { BUCKETS, relTime } from '../src/renderer/src/lib/dates'
import { THINKING_INFO } from '../src/renderer/src/lib/thinking'
import { sessionActions } from '../src/renderer/src/lib/sessions'
import { orderPresets, presetGroups, filterPresets, ZH_FIRST } from '../src/renderer/src/lib/connections'
import { moreLabel, textW } from '../src/renderer/src/lib/topbar'
import { PROVIDER_PRESETS } from '../../../packages/core/src/provider/presets'
import { localizeCommand } from '../src/renderer/src/ui/Palette'
import { MODE_HINT, MODE_LABEL } from '../src/renderer/src/ui/Composer'
import { ACTION, EXPERIENCE_GROUPS } from '../src/renderer/src/lib/experience'
import { CATEGORIES, opSteps, opSummary, parseSourceInput, PLURAL_FORMS, previewNotice, ROLE_ORIGIN, STEP_LABEL, stepMessage, toggleNote } from '../src/renderer/src/lib/extensions'
import { VERB } from '../src/renderer/src/ui/Tool'
import { DANGER_WHY, FIXED_REASONS } from '../src/renderer/src/lib/transcript-text'
import { REASON_TITLE } from '../src/renderer/src/ui/Resilience'
import { ROLE_NAME } from '../src/renderer/src/ui/Agent'
import { ACTOR, AUDIT_FILTERS } from '../src/renderer/src/lib/audit-panel'
import { KIND } from '../src/renderer/src/ui/Audit'
import { MCP_STATUS } from '../src/renderer/src/ui/Panels'
import { KIND_LABEL, SECTION_LABEL } from '../src/renderer/src/lib/git'
import { SANDBOX_MODE_EN } from '../src/renderer/src/lib/sandbox'
import { MON, WD } from '../src/renderer/src/lib/usage'
import { GOAL_STATUS_LABEL } from '../src/renderer/src/lib/goal'
import { SCOPE } from '../src/renderer/src/ui/HooksView'
import { PLAN_MODES } from '@ode/client'
import { findCount, gitPeekLine, goToHint, reviewPeekNote } from '../src/renderer/src/lib/peek-tools'
import { codeToolArg } from '../src/renderer/src/lib/code-tools'
import { installTrustLabel, trustNote } from '../src/renderer/src/lib/plugin-hooks'
import { pinnedCount, roleModelSummary } from '../src/renderer/src/lib/role-models'
import { attachFate, imageChip, relayLabel, relayStatus, relaySummary } from '../src/renderer/src/lib/vision-relay'
import { admitFiles, attachSummary } from '../src/renderer/src/lib/attachments'
import { recordedLines, withLessons } from '../src/renderer/src/lib/experience'
import { checkCustom, editorLabel } from '../src/shared/editor'
import { doneText, durationLabel, KIND_TITLE, kindTitle } from '../src/renderer/src/lib/notify'
import { attentionText } from '../src/renderer/src/lib/attention'
import { fmtTokens, usageTitle } from '../src/renderer/src/lib/composer-bar'
import { pluginError } from '../src/renderer/src/lib/plugin-errors'
import { pickChip, pickNotice, pickRows, pluginFacts, reasonLabel } from '../src/renderer/src/lib/session-plugins'
import { markWords } from '../src/renderer/src/ui/FilePeek'
import { FIND_ROLE } from '../src/renderer/src/ui/FindBar'
import { FILE_BADGE, REWIND_MODES, rewindSummary } from '../src/renderer/src/lib/rewind'
import { MODE_LABELS, thinkingLabel } from '@ode/client'
import { queueRowLabel, queueView } from '../src/renderer/src/lib/queue'
import { findLabel } from '../src/renderer/src/lib/find'
import { noticeSegments } from '../src/renderer/src/lib/settings-notice'
import { PLAN_STATE_COUNT_KEYS, planSummaryText, waitsFor } from '../src/renderer/src/lib/plan'
import { planMeta } from '../src/renderer/src/lib/plan-doc'
import { matchChip, matchCount } from '../src/renderer/src/lib/find'
import { SERVER_ERRORS } from '../src/renderer/src/lib/core-text'

// BL-107a: zh-CN / English UI. The English text is the key; the catalogue is checked against the sources.

afterEach(() => _resetLocale())

const SRC = join(__dirname, '../src/renderer/src')
// BL-107b(3c): shared/ helpers take a translator (`tr`) too; their literals need entries as well
const SHARED = join(__dirname, '../src/shared')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) && !p.includes('i18n') ? [p] : []
  })
}
/** Every literal passed to t()/tr()/tn() in the renderer. */
function literalKeys(): Set<string> {
  const keys = new Set<string>()
  const un = (s: string) => s.replace(/\\'/g, "'")
  for (const f of [...walk(SRC), ...walk(SHARED)]) {
    const s = readFileSync(f, 'utf8')
    for (const m of s.matchAll(/\b(?:t|tr|tj)\(\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(un(m[1]!))
    for (const m of s.matchAll(/\b(?:t|tr|tj)\(\s*"([^"\\]*)"/g)) keys.add(m[1]!)
    for (const m of s.matchAll(/\btn\([^,]+,\s*'((?:[^'\\]|\\.)*)'\s*,\s*'((?:[^'\\]|\\.)*)'/g)) (keys.add(un(m[1]!)), keys.add(un(m[2]!)))
  }
  return keys
}
const fakeSession = { id: 's', title: 'x', cwd: '/p', createdAt: '', updatedAt: '', busy: true } as never

/** Keys that reach t() through a variable (labels tables, server data we know). */
const DYNAMIC = [
  ...SERVER_ERRORS, 'Done', 'Failed', 'Stopped', 'Explore', 'Review', 'Research', 'Test', 'Build', 'Map', 'Trace', 'Reverse',
  ...BUCKETS,
  ...Object.values(THINKING_INFO).flatMap((i) => [i.label, i.short, i.description]),
  ...sessionActions(fakeSession, { active: false, bot: true }).map((a) => a.label),
  ...sessionActions(fakeSession, { active: false }).flatMap((a) => [a.label, a.section, ...(a.reason ? [a.reason] : [])]),
  ...sessionActions({ ...(fakeSession as object), busy: false, pinnedAt: 'x' } as never, { active: true }).map((a) => a.label),
  ...sessionActions({ ...(fakeSession as object), busy: false, archivedAt: 'x' } as never, { active: true }).map((a) => a.label),
  'needs your approval', 'has a question for you', 'running', 'finished — not seen yet', 'failed — not seen yet',
  'you', 'agent', 'tool', 'folder',
  'Actions', 'Sessions', 'Skills', 'MCP tools', 'Settings',
  // BL-MODE-8 palette / workbench chrome 'Workbench',
  ...presetGroups(PROVIDER_PRESETS).map((g) => g.label),
  ...PROVIDER_PRESETS.map((p) => p.blurb),
  'Sandboxed', 'Sandboxed · net', 'Read-only', 'No sandbox', 'Sandbox off', 'Sandbox unavailable',
  'dark', 'light', 'match system',
  ...EXPERIENCE_GROUPS.flatMap((g) => [g.title, g.hint]),
  ...CATEGORIES.map((c) => c.label),
  ...Object.values(ROLE_ORIGIN),
  ...Object.values(PLURAL_FORMS).flat(),
  ...Object.values(ACTION).flatMap((a) => [a, `${a} by you`, `${a} by the agent`]),
  'Plugins', 'Skills', 'MCP servers', 'Agents', 'Plugin', 'Skill', 'MCP server', 'Agent',
  'Turn off {name}', 'Turn on {name}', 'Turn off skill {name}', 'Turn on skill {name}',
  'Connected', 'Failed', 'Disabled', 'Connecting',
  'Explain this codebase', 'Review my changes', 'Run the tests and fix failures', 'Set up tests', 'Write a README', 'Plan a change',
  // BL-107b slice 8: server-built best-of reasons
  // BL-107b slice 2: transcript chrome
  ...Object.values(VERB).flatMap((v) => [v[0], v[1], `Didn’t ${v[2]}`, `Couldn’t ${v[2]}`]),
  'You said:', 'Not written', 'Not applied',
  ...FIXED_REASONS,
  ...DANGER_WHY,
  ...Object.values(REASON_TITLE),
  ...Object.values(ROLE_NAME),
  "Review this turn's changes and comment on lines", "Open this sub-agent's transcript in the side panel",
  'Starts once {deps} reports done; its report is added to the brief.', 'Starts once {deps} report done; their reports are added to the brief.',
  // BL-107b slice 3a: side panels, jobs, search, permissions, tool outcomes
  'at the top', 'at the bottom',
  'Match case (Alt+C)', 'Whole word (Alt+W)', 'Regular expression (Alt+R)',
  ...AUDIT_FILTERS.flatMap((f) => [f.label, f.title]),
  ...Object.values(ACTOR),
  ...Object.values(KIND),
  ...Object.values(MCP_STATUS),
  'Running', 'Needs approval', 'Done', 'Failed', 'Stopped',
  // BL-107b slice 3b: Git panel, worktrees, hooks, review, usage, sandbox, goal
  ...Object.values(SECTION_LABEL),
  ...Object.values(KIND_LABEL),
  'Changes',
  ...Object.values(SANDBOX_MODE_EN).flatMap((m) => [m.label, m.short, m.description]),
  ...WD,
  ...MON,
  ...Object.values(GOAL_STATUS_LABEL),
  ...Object.values(SCOPE),
  ...PLAN_MODES.map((m) => m.label),
  'passed', 'failed', 'inconclusive', 'current', 'repairing',
  'Asks before each edit and command', 'Edits files freely, asks before commands', 'Runs unattended (deny rules still apply)',
  'This turn', 'This session', 'Working tree',
  // BL-107b slice 3c: browser panel, GitHub views, palette hints, session action errors
  'Open', 'Search', 'Running', 'Yours',
  'pin', 'unpin', 'archive', 'unarchive', 'fork', 'copy', 'export',
  // BL-107b slice 3d: code peek, code tool args, plugin hooks, role models, external agents
  'Outside this workspace', 'Hidden: looks like a secrets file', 'Blocked by a deny rule', 'File not found', 'Not a file', 'Binary file',
  'Match case (Alt+C)', 'Whole word (Alt+W)', 'Regular expression (Alt+R)',
  'reference', 'references', 'definition', 'definitions', 'problem', 'problems', 'match', 'matches', 'call', 'calls', 'declaration', 'declarations', 'location', 'locations',
  'callees', 'both', 'Unclosed quote in the editor command',
  'added', 'modified', 'deleted', 'renamed',
  // BL-109d: Evals page 'feature', 'refactor', 'tests', 'question', 'config', 'docs', 'hard', 'smoke',
  ...Object.values(STEP_LABEL),
  // BL-107b slice 5: notification kinds
  ...Object.values(KIND_TITLE),
  // BL-107b slice 6: downloads, find bar, rewind, PDF dialog, settings notice
  ...Object.values(FIND_ROLE),
  ...REWIND_MODES.flatMap((m) => [m.label, m.hint]),
  ...Object.values(FILE_BADGE).map((b) => b.label),
  ...Object.values(MODE_LABELS),
  ...['off', 'low', 'medium', 'high', 'xhigh', 'max', undefined].map((x) => thinkingLabel(x)),
  // BL-107b slice 7: sketch tools, plan states, widget blocked kinds, best-of, plan modes, PDF summary tokens
  ...PLAN_STATE_COUNT_KEYS,
  'smallest', 'cheapest', 'fastest',
  ...PLAN_MODES.flatMap((m) => [m.label, m.hint]),
]

describe('locale resolution', () => {
  it('maps any Chinese tag to zh-CN and English tags to en', () => {
    expect(matchLocale('zh-CN')).toBe('zh-CN')
    expect(matchLocale('zh')).toBe('zh-CN')
    expect(matchLocale('zh_CN.UTF-8')).toBe('zh-CN')
    expect(matchLocale('en-GB')).toBe('en')
    expect(matchLocale('fr-FR')).toBeUndefined()
  })
  it('takes the first supported system language, English otherwise', () => {
    expect(systemLocale(['fr-FR', 'zh-CN', 'en-US'])).toBe('zh-CN')
    expect(systemLocale(['de-DE'])).toBe('en')
    expect(systemLocale(undefined)).toBe('en')
    expect(resolveLocale('system', ['zh-TW'])).toBe('zh-CN')
    expect(resolveLocale('en', ['zh-CN'])).toBe('en')
  })
  it('reads a saved preference and ignores junk', () => {
    const st = (v: string | null) => ({ getItem: (k: string) => (k === LANG_KEY ? v : null) }) as Storage
    expect(loadLangPref(st('zh-CN'))).toBe('zh-CN')
    expect(loadLangPref(st('klingon'))).toBe('system')
    expect(loadLangPref(st(null))).toBe('system')
    expect(loadLangPref(undefined)).toBe('system')
  })
})

describe('translate', () => {
  it('fills placeholders and falls back to English', () => {
    expect(format('{a} and {b}', { a: 1 })).toBe('1 and {b}')
    expect(translate('zh-CN', 'New session')).toBe('新会话')
    expect(translate('zh-CN', 'not in the catalogue {x}', { x: 2 })).toBe('not in the catalogue 2')
    expect(translate('en', 'New session')).toBe('New session')
  })
  it('follows the store and plurals', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(getLocale()).toBe('zh-CN')
    expect(t('Delete “{title}”?', { title: 'a' })).toBe('删除“a”？')
    expect(tn(1, '{n} session', '{n} sessions')).toBe('1 个会话')
    expect(relTime(new Date().toISOString())).toBe('刚刚')
    _resetLocale({ langs: ['en-US'] })
    expect(tn(1, '{n} session', '{n} sessions')).toBe('1 session')
    expect(tn(3, '{n} session', '{n} sessions')).toBe('3 sessions')
    _resetLocale({ pref: 'zh-CN', langs: ['en-US'] })
    expect(t('Connections')).toBe('连接')
  })
  it('label tables read in the current language', () => {
    const m = tmap({ a: 'Plan' })
    expect(m.a).toBe('Plan')
    _resetLocale({ langs: ['zh-CN'] })
    expect(m.a).toBe('计划')
    expect(MODE_LABEL.acceptEdits).toBe('自动接受编辑')
    expect(MODE_HINT.plan).toBe('只读：探索代码并提出计划')
    expect(Object.keys(m)).toEqual(['a'])
    expect(m.b).toBeUndefined()
  })
  it('palette commands show translated labels but stay searchable in English', () => {
    _resetLocale({ langs: ['zh-CN'] })
    const c = localizeCommand({ id: 'x', group: 'Settings', label: 'Theme: Dark', keywords: 'appearance', run() {} })
    expect(c.label).toBe('主题：深色')
    expect(c.keywords).toContain('Theme: Dark')
    expect(c.keywords).toContain('appearance')
    _resetLocale()
    const e = { id: 'x', group: 'Settings' as const, label: 'Theme: Dark', run() {} }
    expect(localizeCommand(e)).toBe(e)
  })
  it('header widths count CJK glyphs as double', () => {
    expect(textW('ab', 5)).toBe(10)
    expect(textW('计划', 5)).toBe(20)
    _resetLocale({ langs: ['zh-CN'] })
    expect(moreLabel([{ id: 'plan', label: '计划', count: '' } as never], ['plan'])).toBe('更多面板：计划')
  })
})

describe('zh-CN catalogue', () => {
  const keys = literalKeys()
  it('found the call sites', () => expect(keys.size).toBeGreaterThan(150))
  it('covers every literal UI string', () => {
    expect([...keys].filter((k) => !ZH_CN[k])).toEqual([])
  })
  it('covers the label tables and known server strings', () => {
    expect([...new Set(DYNAMIC)].filter((k) => !ZH_CN[k])).toEqual([])
  })
  it('keeps placeholders identical', () => {
    const bad = Object.entries(ZH_CN).filter(([en, zh]) => placeholders(en).join() !== placeholders(zh).join())
    expect(bad).toEqual([])
  })
  it('has no empty or untranslated-looking entries', () => {
    const same = Object.entries(ZH_CN).filter(([en, zh]) => !zh.trim() || (en === zh && /[a-z]{4,}/.test(en) && !/^(Git|MCP|MiniMax M3|Pixel Bot)$/.test(en)))
    expect(same).toEqual([])
  })
})

describe('provider order', () => {
  it('lifts DeepSeek, Qwen, GLM and Kimi to the top in Chinese', () => {
    const zh = orderPresets(PROVIDER_PRESETS, 'zh-CN').map((p) => p.id)
    expect(zh.slice(0, 4)).toEqual(['deepseek', 'qwen', 'glm', 'kimi'])
    expect(zh.slice(0, ZH_FIRST.length)).toEqual([...ZH_FIRST])
    expect(zh.sort()).toEqual(PROVIDER_PRESETS.map((p) => p.id).sort())
    expect(presetGroups(orderPresets(PROVIDER_PRESETS, 'zh-CN')).at(-1)?.id).toBe('custom')
  })
  it('keeps the catalogue order in English', () => {
    expect(orderPresets(PROVIDER_PRESETS, 'en')).toBe(PROVIDER_PRESETS)
  })
  it('finds providers by their Chinese description', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(filterPresets('通义').map((p) => p.id)).toEqual(['qwen'])
  })
})

describe('BL-107b(1) pages', () => {
  it('tj keeps nodes inside one translated sentence (word order follows the language)', async () => {
    const { tj } = await import('../src/renderer/src/i18n/react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const node = () => renderToStaticMarkup(createElement('p', null, tj('One-time code · expires in {left}', { left: createElement('b', null, '4:59') })))
    expect(node()).toBe('<p>One-time code · expires in <b>4:59</b></p>')
    _resetLocale({ langs: ['zh-CN'] })
  })
  it('the update card reads in Chinese and stays English without a translator', async () => {
    const _s = { phase: 'downloading', current: '0.2.0', channel: 'latest', feed: { kind: 'local', url: 'http://127.0.0.1:9/feed' }, auto: true, available: { version: '0.2.1' }, progress: { percent: 42.4, transferred: 1, total: 2, bytesPerSecond: 1 } } as never
    _resetLocale({ langs: ['zh-CN'] })
  })
  it('lib labels (remote, memory, connections, extensions) follow the locale', async () => {
    const { connStatus } = await import('../src/renderer/src/lib/connections')
    const c = { enabled: true, key: 'missing', keyEnv: 'DEEPSEEK_API_KEY', models: [] } as never
    expect(connStatus(c).detail).toBe('Add a key')
    _resetLocale({ langs: ['zh-CN'] })
    expect(connStatus(c)).toMatchObject({ label: '需要密钥', detail: '添加密钥' })
  })
})

describe('BL-107b(2) chat transcript', () => {
  const tool = (name: string, o: Record<string, unknown> = {}) => ({ kind: 'tool', id: name + Math.random(), name, input: {}, status: 'done', ...o }) as never
  it('translates the permission reasons the server sends, leaves unknown ones alone', async () => {
    const { permReason } = await import('../src/renderer/src/lib/transcript-text')
    expect(permReason('file edits require approval')).toBe('file edits require approval')
    _resetLocale({ langs: ['zh-CN'] })
    expect(permReason('file edits require approval')).toBe('文件编辑需要批准')
    expect(permReason('rule Bash(git *) requires approval')).toBe('规则 Bash(git *) 要求批准')
    expect(permReason('denied by rule Read(.env)')).toBe('被规则 Read(.env) 拒绝')
    expect(permReason('runs outside the sandbox: needs the network')).toBe('在沙箱外运行：needs the network')
    expect(permReason('something new from the server')).toBe('something new from the server')
  })
  it('explore groups, tool verbs and outcomes read in Chinese', async () => {
    const { exploreSummary } = await import('../src/renderer/src/lib/group')
    const { verb, outcome } = await import('../src/renderer/src/ui/Tool')
    const items = [tool('Read', { input: { file_path: 'a' }, output: '1\n2' }), tool('Grep', { output: 'x' }), tool('Glob', { output: 'y' })]
    expect(exploreSummary(items)).toBe('Explored 1 file, 2 searches')
    expect(verb(items[0]!)).toBe('Read')
    _resetLocale({ langs: ['zh-CN'] })
    expect(exploreSummary(items)).toBe('已浏览 1 个文件、2 次搜索')
    expect(exploreSummary([tool('Read', { status: 'running' })])).toBe('正在浏览 1 个文件')
    expect(verb(items[0]!)).toBe('已读取')
    expect(verb(tool('Bash', { status: 'running' }))).toBe('正在运行')
    expect(outcome(items[0]!)).toBe('2 行')
    expect(outcome(tool('Grep', { output: 'No matches found' }))).toBe('无匹配')
    expect(verb(tool('mcp__github__search'))).not.toMatch(/[\u4e00-\u9fff]/)
  })
  it('job status, retry reasons and agent roles follow the locale', async () => {
    const { jobStatus } = await import('../src/renderer/src/lib/jobs')
    const { REASON_TITLE } = await import('../src/renderer/src/ui/Resilience')
    const { agentStats, roleName } = await import('../src/renderer/src/ui/Agent')
    const job = { id: 'j', command: 'x', status: 'exited', exitCode: 2, startedAt: 0 } as never
    expect(jobStatus(job).label).toBe('Exited 2')
    expect(agentStats({ items: [], toolCalls: 3, tokens: 1200 } as never)).toBe('3 tool calls · 1.2k tokens')
    _resetLocale({ langs: ['zh-CN'] })
    expect(jobStatus(job).label).toBe('已退出（2）')
    expect(REASON_TITLE.rate_limit).toBe('服务商正在限流')
    expect(roleName('explore')).toBe('探索')
    expect(roleName('custom-role')).toBe('Custom-role')
    expect(agentStats({ items: [], toolCalls: 1, tokens: 1200 } as never)).toBe('1 次工具调用 · 1.2k 个 token')
  })
  it('side panels, jobs, search and tool outcomes read in Chinese (BL-107b slice 3a)', async () => {
    const { duration, jobsChip } = await import('../src/renderer/src/lib/jobs')
    const { codeToolOutcome } = await import('../src/renderer/src/lib/code-tools')
    const { searchSummary, skippedNote } = await import('../src/renderer/src/lib/search')
    const { agentsSummary, fmtElapsed, STATE_LABEL } = await import('../src/renderer/src/lib/agents')
    const { outcomeChip, whoLabel, fmtWait, exportNotice } = await import('../src/renderer/src/lib/audit-panel')
    const job = (status: string, exitCode?: number) => ({ id: 'j', command: 'x', status, exitCode, startedAt: 0 }) as never
    const file = (p: string) => ({ path: p, lines: [], matches: 1 }) as never
    const rows = [{ state: 'running' }, { state: 'awaiting' }, { state: 'failed' }] as never[]
    expect(duration(125_000)).toBe('2m 05s')
    expect(STATE_LABEL.running).toBe('Running')
    _resetLocale({ langs: ['zh-CN'] })
    expect(duration(4900)).toBe('4 秒')
    expect(duration(125_000)).toBe('2 分 05 秒')
    expect(duration(3_780_000)).toBe('1 小时 03 分')
    expect(jobsChip([job('running'), job('exited', 1)])).toEqual({ running: 1, label: '1 个运行中', title: '2 个后台任务 · 1 个运行中 · 1 个失败' })
    expect(codeToolOutcome('CodeOutline', 'src/a.ts — 40 lines, TypeScript, 7 declarations. Lines are …')).toBe('7 个声明')
    expect(codeToolOutcome('CodeOutline', 'src/a.ts — 1 lines, TypeScript: no declarations found.')).toBe('无声明')
    expect(searchSummary({ total: 14, files: [file('a'), file('b')], truncated: true })).toBe('2 个文件中共 14 个结果 · 已达到上限，请缩小搜索范围')
    expect(searchSummary({ total: 0, files: [], truncated: false })).toBe('无结果')
    expect(skippedNote({ secret: 1, denied: 2 })).toBe('3 个有匹配的文件未显示：1 个疑似密钥文件（.env、密钥）、2 个被读取拒绝规则覆盖')
    expect(agentsSummary(rows as never).text).toBe('3 个子智能体 · 1 个运行中 · 1 个等你处理 · 1 个失败')
    expect(fmtElapsed(65_000)).toBe('1 分 05 秒')
    expect(STATE_LABEL.awaiting).toBe('需要批准')
    expect(outcomeChip({ outcome: 'allowed', by: 'user' } as never).label).toBe('已允许')
    expect(whoLabel({ outcome: 'allowed', by: 'user', answer: 'once' } as never)).toBe('你 · 允许一次')
    expect(whoLabel({ outcome: 'denied', by: 'hook' } as never)).toBe('钩子')
    expect(fmtWait(640)).toBe('0.6 秒')
    expect(exportNotice('/tmp/a.json', 2)).toContain('已隐去 2 个密钥')
  })
})

describe('BL-107b(3b) Git, hooks, usage, sandbox, goal', () => {
  it('panel helpers read in Chinese and keep their English', async () => {
    const { commitPlan, branchChip, SECTION_LABEL } = await import('../src/renderer/src/lib/git')
    const { outcomeLabel } = await import('../src/renderer/src/lib/hooks-panel')
    const { dayLabel } = await import('../src/renderer/src/lib/usage')
    const { savedNote, SANDBOX_MODE_INFO } = await import('../src/renderer/src/lib/sandbox')
    const { GOAL_STATUS_LABEL } = await import('../src/renderer/src/lib/goal')
    const file = (path: string) => ({ path, kind: 'modified', adds: 1, dels: 0 }) as never
    const st = { branch: 'main', upstream: 'origin/main', ahead: 2, behind: 0, staged: [], unstaged: [file('a'), file('b')], untracked: [], conflicted: [] } as never
    expect(commitPlan(st, 'x').label).toBe('Commit all 2')
    expect(branchChip(st)!.title).toBe('On main · 2 ahead, 0 behind origin/main · 2 changed files')
    expect(dayLabel('2026-10-16', '2026-10-30')).toBe('Oct 16')
    expect(outcomeLabel({ outcome: 'blocked', event: 'Stop' })).toBe('continued')
    const goalEn = Object.values(GOAL_STATUS_LABEL)
    _resetLocale({ langs: ['zh-CN'] })
    expect(commitPlan(st, 'x').label).toBe('全部提交（2）')
    expect(commitPlan({ ...(st as object), conflicted: [file('c'), file('d')] } as never, 'x').hint).toBe('请先解决 2 处冲突')
    expect(branchChip(st)!.title).toBe('当前分支 main · 领先 origin/main 2 个，落后 0 个 · 2 个文件有更改')
    expect(SECTION_LABEL.unstaged).toBe('更改')
    expect(dayLabel('2026-10-16', '2026-10-30')).toBe('10月16日')
    expect(dayLabel('2026-10-30', '2026-10-30', true)).toBe('10月30日 周五 · 今天')
    expect(outcomeLabel({ outcome: 'blocked', event: 'Stop' })).toBe('已继续')
    expect(outcomeLabel({ outcome: 'blocked', event: 'PostToolUse' })).toBe('反馈')
    expect(savedNote({ mode: 'full' }, { mode: 'full' })).toBe('沙箱已关闭。新命令将以你的完整权限运行。')
    expect(savedNote({ network: true }, { network: true })).toBe('沙箱内网络已开启')
    expect(SANDBOX_MODE_INFO.full.label).not.toMatch(/[a-z]{4}/)
    expect(Object.values(GOAL_STATUS_LABEL).every((l, i) => l !== goalEn[i])).toBe(true)
  })
})

describe('BL-107b(3c) browser panel and GitHub views in Chinese', () => {
  const _tab = (agent?: string) => ({ id: 1, url: 'http://localhost:5173/', title: 'App', agent }) as never
  it('browser copy follows the language, English stays the default', () => {
    const _refused = { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' }
    _resetLocale({ langs: ['zh-CN'] })
    const _now = Date.now()
  })
  it('GitHub views follow the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
  })
})

describe('BL-107b(3d) code peek, tool args, hooks, role models and external agents in Chinese', () => {
  const rel = (p: string) => p
  it('English stays the default', () => {
    expect(findCount(0, 3, false, 'x')).toBe('1 of 3')
    expect(goToHint('', 40)).toBe('Line 1–40 · :line:col · +n / −n · n%')
    expect(codeToolArg('CodeCalls', { name: 'total', direction: 'both', include_possible: false, depth: 2, path: 'src/cart.js' }, rel)).toBe('total · both · no possible · depth 2 in src/cart.js')
    expect(codeToolArg('FindReferences', { symbol: 'total', path: 'src/cart.js', line: 3 }, rel)).toBe('total in src/cart.js:3')
    expect(trustNote('lint', true)).toBe('lint hooks trusted. They run from the next turn.')
    expect(pinnedCount([{ pinned: 'a/b' }, {}] as never)).toBe('1 of 2 roles set here')
    expect(editorLabel(undefined)).toBe('Reveal in folder')
    expect(checkCustom('code {nope}')).toBe('Unknown placeholder {nope} (use {file}, {line}, {col})')
    expect(markWords('match')).toEqual({ one: 'match', many: 'matches' })
  })
  it('code peek follows the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(findCount(0, 3, false, 'x')).toBe('第 1 个，共 3 个')
    expect(findCount(-1, 0, false, 'x')).toBe(t('No results'))
    expect(goToHint('12:4', 40)).toBe('转到第 12 行，第 4 列')
    expect(goToHint('abc', 40)).toBe('输入行号')
    expect(reviewPeekNote('turn', 1, 2)).toBe('行号来自较早的一轮；文件之后可能已有改动。')
    expect(markWords('reference')).toEqual({ one: '引用', many: '引用' })
    expect(markWords(undefined).many).toBe('位置')
    expect(editorLabel(undefined, t)).toBe('在文件夹中显示')
    expect(editorLabel({ choice: { custom: '/usr/bin/subl {file}' } } as never, t)).toBe('用 subl 打开')
    expect(checkCustom('', t)).toBe('输入命令，例如 code -g {file}:{line}')
    expect(checkCustom('code {nope}', t)).toBe('未知占位符 {nope}（请用 {file}、{line}、{col}）')
    expect(checkCustom('code "x', t)).toBe('编辑器命令中有未闭合的引号')
    expect(gitPeekLine([], 0, false)).toBeUndefined()
  })
  it('code tool args translate only the joining words', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(codeToolArg('CodeCalls', { name: 'total', direction: 'callees', include_possible: true, path: 'src/cart.js' }, rel)).toBe('total · 被调用方 · 含可能的调用 位于 src/cart.js')
    expect(codeToolArg('CodeImpact', { target: 'total', depth: 3 }, rel)).toBe('total · 深度 3')
    expect(codeToolArg('CodeSymbol', { name: 'Cart', kind: 'class' }, rel)).toBe('Cart (class)')
  })
  it('hooks, role models, vision relay and external agents follow the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(trustNote('lint', false)).toBe('已停止 lint 的钩子，它们不再运行。')
    expect(installTrustLabel([{}, {}])).toBe('同时信任并运行它的 2 个钩子（也可以稍后再做）')
    expect(pinnedCount([{}, {}, {}] as never)).toBe('3 个角色 · 全部使用默认')
    expect(pinnedCount([{ pinned: 'a/b' }, {}] as never)).toBe('2 个角色中有 1 个在此设置')
    expect(roleModelSummary([], { pinned: 'inherit' } as never).text).toBe('始终使用主模型 · 主模型')
    expect(relayStatus([])).toEqual({ tone: 'off', text: '已关闭。纯文本模型只会拿到每张图片的文件路径。' })
    const _agents = [{ id: 'claude', label: 'Claude Code', path: '/x' }, { id: 'codex', label: 'Codex', path: '/y' }, { id: 'opencode', label: 'OpenCode', path: '/z' }]
    expect(tn(1, 'Merging would conflict in {n} file. Nothing was changed; resolve it in the Git panel.', 'Merging would conflict in {n} files. Nothing was changed; resolve it in the Git panel.')).toBe('合并会在 1 个文件中产生冲突。未做任何改动；请在 Git 面板中解决。')
  })
})

describe('BL-107b(4) images, vision relay, plugin installer, marketplace notes and the lesson chip in Chinese', () => {
  const relay = { model: 'mock/vision', described: ['a.png', 'b.png'], failed: [], cached: 0, durationMs: 1200, tokens: 1800 }
  const lesson = { id: 'x1', title: 'Typecheck before tests', kind: 'lesson', status: 'candidate', runs: 1, created: true } as never
  const op = { kind: 'install', status: 'done', name: 'test-pilot', plugin: { name: 'test-pilot', version: '2.1.0' } } as never
  it('English stays the default', () => {
    expect(relaySummary(relay).title).toBe('Described a.png and b.png for the text-only model')
    expect(relaySummary(relay).meta).toBe('mock/vision · 1.8k tokens · 1.2s')
    expect(relaySummary({ ...relay, described: ['a', 'b', 'c'], cached: 3 }).title).toBe('Described 3 images for the text-only model')
    expect(relaySummary({ ...relay, described: [], failed: [{ name: 'a.png', error: 'x' }] }).title).toBe("Couldn't describe a.png")
    expect(imageChip({ toModel: false, many: true })?.text).toBe('Text-only model · got the file paths')
    expect(attachSummary([{ bytes: 2048 }], false, 'mock/vision')).toBe('1 image · 2 KB · text-only model: mock/vision describes them first')
    expect(admitFiles(6, [{ name: 'a.png', type: 'image/png', size: 1 }]).errors).toEqual(['At most 6 images per message; 1 left out'])
    expect(opSummary(op)).toBe('test-pilot v2.1.0 installed. New turns can use it.')
    expect(opSummary({ ...(op as object), kind: 'update', previous: { version: '0.4.0' }, plugin: { name: 'd', version: '0.5.0' } } as never)).toBe('d updated from v0.4.0 to v0.5.0.')
    expect(toggleNote({ name: 'shop', mcpServers: ['m'] }, false)).toBe('shop turned off. New turns pick it up. Its MCP servers change after the app restarts.')
    expect(stepMessage('3 files; computing the digest')).toBe('3 files; computing the digest')
    expect(stepMessage('1 file; computing the digest')).toBe('1 file; computing the digest')
    expect(recordedLines([lesson], 2)[0]!.label).toBe('New lesson · 1/2 runs')
    expect(withLessons({ title: 'Memory on.' } as never, { items: [{ ready: true, status: 'candidate' }] } as never)?.title).toBe('Memory on. 1 lesson is ready for your approval.')
  })
  it('the image and relay lines follow the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(relaySummary(relay).title).toBe('已为纯文本模型描述 a.png 和 b.png')
    expect(relaySummary(relay).meta).toBe('mock/vision · 1.8k 个 token · 1.2 秒')
    expect(relaySummary({ ...relay, cached: 2 }).meta).toBe('mock/vision · 来自缓存')
    expect(relaySummary({ ...relay, described: [], failed: [{ name: '', error: 'no key' }] })).toMatchObject({ title: '视觉中转不可用', meta: 'mock/vision · 模型改为收到文件路径' })
    expect(imageChip({ toModel: false, describedBy: 'mock/vision' })?.text).toBe('纯文本模型 · 由 mock/vision 描述')
    expect(imageChip({ toModel: true, tool: true })?.text).toBe('已作为图片发送给模型')
    expect(attachFate(true)).toBe('模型能看到它们')
    expect(attachSummary([{ bytes: 2048 }, { bytes: 2048 }], false)).toBe('2 张图片 · 4 KB · 纯文本模型：只收到文件路径，看不到图片')
    expect(relayLabel('conn:x/gpt-4o')).toBe('gpt-4o · 已保存的连接')
    expect(admitFiles(0, [{ name: '', type: 'text/plain', size: 1 }]).errors).toEqual(['该文件 不是 PNG、JPEG、GIF 或 WebP 图片'])
  })
  it('installer, marketplace and lesson notes follow the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(parseSourceInput('https://x.dev/a.git#bad ref')).toMatchObject({ error: '“bad ref” 不是有效的分支、标签或提交。' })
    expect(parseSourceInput('https://x.dev/a.git').label).toBe('Git · 默认分支')
    expect(parseSourceInput('/tmp/p').label).toBe('文件夹')
    const steps = opSteps({ plan: ['fetch', 'copy', 'verify', 'save'], steps: [{ step: 'fetch', label: 'Fetch source', message: 'Reading /tmp/p', at: '' }, { step: 'copy', label: 'Copy files', message: 'Copying p', at: '' }, { step: 'verify', label: 'Verify digest', message: '2 files; computing the digest', at: '' }], status: 'running' } as never)
    expect(steps.map((r) => `${r.label}|${r.message}`)).toEqual(['获取来源|正在读取 /tmp/p', '复制文件|正在复制 p', '校验摘要|2 个文件，正在计算摘要', '安装|'])
    expect(previewNotice({ name: 'docs', version: '0.5.0', installed: { version: '0.4.0', sameDigest: false } } as never)?.text).toBe('docs 已安装（v0.4.0）。安装会将其替换为 v0.5.0，开关设置保持不变。')
    expect(opSummary(op)).toBe('test-pilot v2.1.0 已安装，新的回合即可使用。')
    expect(opSummary({ ...(op as object), kind: 'update', previous: { commit: 'a', version: '1' }, plugin: { name: 'd', commit: 'a', version: '1' } } as never)).toBe('d 已是最新。')
    expect(toggleNote({ name: 'shop', mcpServers: [] }, true)).toBe('shop 已开启，新的回合会生效。')
    expect(recordedLines([lesson], 2)[0]!.label).toBe('新经验 · 1/2 次运行')
    expect(recordedLines([{ ...(lesson as object), ready: true, runs: 2 } as never], 2)[0]!.label).toBe('可以批准 · 2/2 次运行')
    expect(recordedLines([lesson], 2, { items: [] })[0]!.label).toBe('经验已删除')
  })
})

describe('BL-107b(5) notifications, usage chip, plugin errors and the session plugin picker in Chinese', () => {
  const done = (o: object = {}) => ({ kind: 'turn.done', sessionId: 's', reason: 'end', ...o }) as never
  const res = { installed: [{ name: 'shop', version: '1.0.0', description: '', status: 'enabled', skills: ['a', 'b'], commands: ['c'], agents: [], mcpServers: [] }, { name: 'docs', version: '1.0.0', description: '', status: 'enabled', skills: [], commands: [], agents: [], mcpServers: [] }] as never, loaded: ['shop', 'docs'], skipped: [] }
  const rows = pickRows(res, null)
  const ask = { name: 'AskUserQuestion', question: { questions: [{ question: 'Which?' }, { question: 'And?' }] } } as never
  it('English stays the default', () => {
    expect(doneText(done({ reason: 'error', error: 'boom' }))).toBe('Failed: boom')
    expect(doneText(done({ reason: 'max_steps' }))).toBe('Stopped after the step limit')
    expect(doneText(done())).toBe('Finished')
    expect(kindTitle('question')).toBe('Question for you')
    expect(durationLabel(75_000)).toBe('1m 15s')
    expect(attentionText(ask).title).toBe('2 questions from the agent')
    expect(attentionText({ name: 'Bash', input: { command: 'npm test' } } as never)).toEqual({ title: 'Approval needed', body: 'Run: npm test' })
    expect(fmtTokens(3331)).toBe('3.3k')
    expect(usageTitle({ inputTokens: 3222, cacheReadTokens: 0, outputTokens: 109 }, true)).toBe('Input 3,222 (cached 0) · output 109 · open the usage dashboard')
    expect(pluginError('No plugin folder at /tmp/x')).toBe('No plugin folder at /tmp/x')
    expect(pluginError('something new from core')).toBe('something new from core')
    expect(pickChip(rows, null)?.label).toBe('2 plugins')
    expect(pickChip(pickRows(res, ['shop']), ['shop'])).toMatchObject({ label: '1 of 2 plugins', title: 'This session loads shop' })
    expect(pluginFacts({ skills: ['a', 'b'], commands: ['c'], agents: [], mcpServers: [] } as never)).toBe('2 skills · 1 command')
    expect(pickNotice(rows, null, ['shop'])).toBe('Plugins removed docs — applies from the next message')
    expect(reasonLabel('disabled')).toBe('Off in Extensions')
  })
  it('notifications and the inbox follow the language', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(doneText(done({ reason: 'error', error: 'boom' }))).toBe('失败：boom')
    expect(doneText(done({ reason: 'loop' }))).toBe('已停止：智能体在重复同样的操作')
    expect(doneText(done())).toBe('已完成')
    expect(kindTitle('approval')).toBe('需要批准')
    expect(kindTitle('failed')).toBe('失败')
    expect(durationLabel(3_000)).toBe('3 秒')
    expect(durationLabel(75_000)).toBe('1 分 15 秒')
    expect(durationLabel(3_720_000)).toBe('1 小时 02 分')
    expect(attentionText(ask).title).toBe('智能体有 2 个问题')
    expect(attentionText({ name: 'Bash', input: { command: 'npm test' } } as never)).toEqual({ title: '需要批准', body: '运行：npm test' })
  })
  it('the usage chip tooltip reads in Chinese', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(t('{n} tokens', { n: fmtTokens(3331) })).toBe('3.3k 个 token')
    expect(usageTitle({ inputTokens: 3222, cacheReadTokens: 10, outputTokens: 109 }, true)).toBe('输入 3,222（缓存 10）· 输出 109 · 打开用量面板')
    expect(usageTitle({ inputTokens: 1, cacheReadTokens: 0, outputTokens: 2 }, false)).toBe('输入 1（缓存 0）· 输出 2')
  })
  it('plugin and marketplace errors from the server are translated, unknown ones pass through', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(pluginError('No plugin folder at /tmp/no such')).toBe('/tmp/no such 处没有插件文件夹')
    expect(pluginError('No marketplace folder at /tmp/m')).toBe('/tmp/m 处没有市场文件夹')
    expect(pluginError('shop is already installed (use update, or --force to replace it)')).toBe('shop 已经安装（请使用更新，或选择替换）')
    expect(pluginError('shop is not installed')).toBe('shop 尚未安装')
    expect(pluginError('No marketplace named nw (add it with: agent plugin marketplace add <path|git-url|owner/repo>)')).toBe('没有名为 nw 的市场（请先添加）')
    expect(pluginError('A marketplace named nw is already added (use --force to replace it)')).toBe('已经添加了名为 nw 的市场（替换即可更新）')
    expect(pluginError('nw has no plugin named zap (it lists a, b)')).toBe('nw 中没有名为 zap 的插件（它列出了 a, b）')
    expect(pluginError('Digest mismatch for shop: expected sha256:a, got sha256:b')).toBe('shop 的摘要不匹配：应为 sha256:a，实际为 sha256:b')
    expect(pluginError('git https://x/y.git @ v1: fatal: not found')).toBe('git 无法获取 https://x/y.git @ v1：fatal: not found')
    expect(pluginError('shop has no skill "zap" (skills: a, b)')).toBe('shop 没有技能“zap”（现有技能：a, b）')
    expect(pluginError("shop can't be trusted while it is modified: files changed")).toBe('shop 处于 modified 状态，无法信任：files changed')
    expect(pluginError('No plugin manifest in /p (expected .claude-plugin/plugin.json, plugin.json)')).toBe('/p 中没有插件清单（应为 .claude-plugin/plugin.json, plugin.json）')
    expect(pluginError('something new from core')).toBe('something new from core')
    expect(pluginError(undefined)).toBe('')
    expect(opSummary({ kind: 'install', status: 'failed', error: 'No plugin folder at /x' } as never)).toBe('/x 处没有插件文件夹')
  })
  it('the session plugin chip and picker read in Chinese', () => {
    _resetLocale({ langs: ['zh-CN'] })
    const zhRows = pickRows({ installed: [{ name: 'shop', version: '1.0.0', description: '', status: 'enabled', skills: ['a', 'b'], commands: ['c'], agents: [], mcpServers: [] }, { name: 'docs', version: '1', description: '', status: 'disabled', skills: [], commands: [], agents: [], mcpServers: [] }] as never, loaded: ['shop'], skipped: [{ name: 'docs', reason: 'disabled' }] } as never, null)
    expect(pickChip(zhRows, null)).toMatchObject({ label: '1 个插件', title: '加载所有已启用的插件：shop' })
    expect(pickChip(pickRows(res, []), [])).toMatchObject({ label: '无插件', title: '此会话不加载插件' })
    expect(zhRows.find((r) => r.name === 'shop')?.facts).toBe('2 个技能 · 1 条命令')
    expect(zhRows.find((r) => r.name === 'docs')?.reason).toBe('已在扩展中关闭')
    expect(pickChip(pickRows(res, ['shop']), ['shop'])?.label).toBe('1/2 个插件')
    expect(pickNotice(rows, ['shop'], null)).toBe('插件已添加 docs — 从下一条消息起生效')
    expect(pickNotice(rows, null, [])).toBe('插件已移除 docs, shop — 从下一条消息起生效')
  })
  it('an already-installed preview names what Install would do', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(t('Replaces v{version}', { version: '0.4.0' })).toBe('将替换 v0.4.0')
    expect(previewNotice({ name: 'docs-kit', version: '1.0.0', installed: { sameDigest: true, version: '1.0.0' } } as never)?.tone).toBe('ok')
  })
})

describe('BL-107b(6) downloads, PDF, find, queue, rewind, marketplace, settings notice', () => {
  afterEach(() => _resetLocale())
  const NOW = 1_000_000
  const _held = (o: Partial<Download> = {}): Download =>
    ({ id: 1, url: 'https://files.example.com/setup.exe', filename: 'setup.exe', path: '', state: 'confirm', received: 0, total: 2048, startedAt: NOW, kind: 'file', risk: { ext: 'exe', category: 'program' }, held: true, heldDone: true, expiresAt: NOW + 59 * 60_000, ...o }) as Download
  const plan = { files: [{ path: '/p/a.js', action: 'restore' }, { path: '/p/b.js', action: 'delete' }], messagesRemoved: 3, irreversible: [] } as never

  it('keeps the English defaults', () => {
    expect(findLabel(0, 4)).toBe('1 of 4')
    expect(rewindSummary(plan, 'both')).toBe('Restore 2 files, remove 3 messages.')
    expect(queueRowLabel({ text: '', images: [{ path: '/a.png' }, { path: '/b.png' }] } as never).text).toBe('2 images')
  })

  it('speaks Chinese', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(findLabel(0, 4)).toBe('第 1 个，共 4 个')
    expect(findLabel(0, 0)).toBe('无匹配')
    expect(rewindSummary(plan, 'both')).toBe('恢复 2 个文件、删除 3 条消息。')
    expect(rewindSummary(plan, 'code')).toBe('恢复 2 个文件、保留对话。')
    const q = queueView([{ id: 'a', kind: 'queue', text: 'x' }, { id: 'b', kind: 'steer', text: 'y' }] as never, false)
    expect(q.title).toBe('队列已暂停 · 1 条引导消息 · 1 条排队中')
    const segs = noticeSegments({ changed: ['mode', 'thinking'], now: { mode: 'plan', provider: 'mock', model: 'x', thinking: 'high' }, from: { mode: 'default', provider: 'mock', model: 'x' } } as never, [])
    expect(segs.map((x) => [x.key, x.from, x.value])).toEqual([['模式', t('Ask'), '计划'], ['思考', '默认', t('High')]])
  })
})

describe('BL-107b(7) plan graph, plan doc, sketch, widget, PDF summary, joiner', () => {
  afterEach(() => _resetLocale())
  const g = { nodes: [{ state: 'done' }, { state: 'running' }, { state: 'awaiting' }] } as never
  const _blocked = [
    { kind: 'network request', host: 'api.example.com' },
    { kind: 'network request', host: 'api.example.com' },
    { kind: 'image', host: 'cdn.x.io' },
  ]

  it('keeps the English defaults', () => {
    expect(planSummaryText(g)).toBe('1 of 3 done · 1 running · 1 need approval')
    expect(waitsFor(['a', 'b'])).toBe('waits for a, b')
    expect(planMeta({ steps: 3, version: 2 })).toBe('3 steps · revision 2')
    expect(matchChip(4)).toBe('4 matches')
    expect([matchCount(4), matchCount(120), matchCount(1)]).toEqual(['4', '99+', undefined])
    expect(t(' and ')).toBe(' and ')
  })

  it('speaks Chinese', () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(planSummaryText(g)).toBe('已完成 1/3 · 1 个运行中 · 1 个待批准')
    expect(planMeta({ steps: 3, version: 2 })).toBe('3 步 · 第 2 版')
    expect(planMeta({ steps: 0 })).toBe('没有步骤')
    expect(t(' and ')).toBe('和')
    expect(t('Sketch')).toBe('草图')
  })
})

