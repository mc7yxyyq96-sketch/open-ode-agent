// @ts-nocheck — mechanical extract of App.tsx palette body; App.tsx stays the typed owner.
/**
 * command-palette entries for the desktop app (extracted from App.tsx, no behavior change).
 * `buildAppCommands(d)` builds the list; App.tsx owns state and wires the deps bag.
 */
import { openRiskPanel } from '../lib/risk'
import { openAutoArchive } from '../lib/auto-archive'
import { openPresets } from '../lib/presets'
import { MODE_LABELS, PLAN_MODES } from '@ode/client'
import type {
  ReviewScope,
} from '@ode/server'
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Blocks,
  Braces,
  Brain,
  BrainOff,
  ChartColumn,
  Command as CommandIcon,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileDiff,
  FileJson,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitFork,
  GraduationCap,
  History,
  Milestone,
  House,
  Info,
  Keyboard,
  Languages,
  Layers,
  ListChecks,
  MessageCircleQuestionMark,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  Network,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plug,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  Target,
  TextSearch,
  Volume2,
  VolumeX,
  Webhook,
  ShieldAlert,
} from 'lucide-react'
import { BookmarkPlus, FlaskConical } from 'lucide-react'
import { LOCALE_NAME, LOCALES, t, tn, type LangPref } from '../i18n'
import { serverError } from '../lib/core-text'
import { readyCount } from '../lib/experience'
import type { ExtCategory } from '../lib/extensions'
import type { GoalDraft } from '../lib/goal'
import { memoryChip } from '../lib/memory'
import { noRememberArmed, offerNoRemember } from '../lib/no-remember'
import { REPLY_CHOICES, replyChoiceLabel, replySetting, } from '../lib/reply-language'
import { sandboxChip } from '../lib/sandbox'
import { THINKING_INFO } from '../lib/thinking'
import { MODE_HINT, MODE_ICON, MODE_LABEL } from './Composer'
import { modKey } from './hooks'
import type { MemoryTab } from './Memory'
import { type Command } from './Palette'
import { projectName } from './Sidebar'

/** Overlay kinds App.tsx owns — structural mirror so this module stays free of App's state machine. */
export type AppOverlay =
  | null
  | { kind: 'security' }
  | { kind: 'palette'; q?: string }
  | { kind: 'keys' }
  | { kind: 'rewind'; index: number }
  | { kind: 'timeline' }
  | { kind: 'usage' }
  | { kind: 'extensions'; cat?: ExtCategory; library?: boolean }
  | { kind: 'connections' }
  | { kind: 'roleModels' }
  | { kind: 'review'; scope: ReviewScope; index?: number; path?: string }
  | { kind: 'goal'; draft: GoalDraft }
  | { kind: 'sandbox' }
  | { kind: 'codeIndex' }
  | { kind: 'languageServers' }
  | { kind: 'memory'; tab?: MemoryTab }
  | { kind: 'goToFile' }
  | { kind: 'about'; licenses?: boolean }
  | { kind: 'feedback'; from?: 'about' }
  | { kind: 'selfImprove'; tab?: 'optimize' | 'evolve' | 'evalsets'; target?: string }

// Intentionally structural: App passes a bag; keeping every field optional-typed would fight the extract.
export type AppCommandsDeps = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any
}

export function buildAppCommands(d: AppCommandsDeps): Command[] {
  return buildAppCommandsImpl(d)
}

/** Impl takes `any` so the moved palette body type-checks without re-annotating every closure. */
function buildAppCommandsImpl(d: any): Command[] {
  const {
    goHome,
    openGoal,
    detail,
    state,
    cwd,
    newSession,
    modeLayout,
    compact,
    stop,
    setPanel,
    openSearch,
    openGoTo,
    peekTarget,
    badge,
    setInboxTab,
    notify,
    setNotify,
    setOverlay,
    client,
    memory,
    experience,
    loadExperience,
    setSessionMemory,
    noRememberFor,
    toggleNoRemember,
    chatLessons,
    chatLessonsRef,
    setError,
    setKeptOut,
    setTour,
    diag,
    config,
    sandbox,
    setPermViewReq,
    git,
    setGitFocus,
    setWtNewKey,
    setGitDraftKey,
    side,
    sidePref,
    toggleSidebar,
    setSidePref,
    lastUserIndex,
    setRenaming,
    sessions,
    sessionAction,
    openFind,
    open,
    forkAt,
    planWaiting,
    executePlan,
    setMode,
    theme,
    lang,
    reply,
    pickReply,
    setDiffMode,
    thinkLevels,
    setThinking,
    setModel,
    skills,
    mcp,
    composer,
    setDraft,
    chip,
  } = d

  const c: Command[] = [
    { id: 'home', group: 'Actions', label: 'Go to home', icon: <House size={15} />, run: goHome },
    {
      id: 'goal',
      group: 'Actions',
      label: 'Set a goal…',
      hint: 'work until verified',
      keywords: 'goal acceptance criteria verify loop until done objective',
      icon: <Target size={15} />,
      disabled: !detail || state.busy || detail.mode === 'plan',
      run: () => openGoal(),
    },
    { id: 'new', group: 'Actions', label: 'New session in this folder', icon: <MessageSquarePlus size={15} />, shortcut: `${modKey()}N`, disabled: !cwd, run: () => newSession(cwd) },
    ...modeLayout.commands,
    { id: 'open', group: 'Actions', label: 'Open folder…', icon: <FolderOpen size={15} />, shortcut: `${modKey()}O`, run: () => newSession() },
    {
      id: 'compact',
      group: 'Actions',
      label: 'Compact conversation',
      hint: 'summarize older turns to free context',
      keywords: 'context summarize tokens /compact',
      icon: <Layers size={15} />,
      disabled: !detail || state.busy,
      run: () => compact(),
    },
    { id: 'stop', group: 'Actions', label: 'Stop the agent', icon: <Square size={14} />, disabled: !state.busy, run: stop },
    { id: 'panel.plan', group: 'Actions', label: 'Show plan', icon: <ListChecks size={15} />, run: () => setPanel('plan') },
    { id: 'panel.side', group: 'Actions', label: 'Side chat: ask about this chat', hint: 'not added to the chat', keywords: 'btw side question aside ask about chat while working 旁聊', icon: <MessageCircleQuestionMark size={15} />, disabled: !detail, run: () => setPanel('side') },
    { id: 'panel.agents', group: 'Actions', label: 'Show sub-agents', icon: <Network size={15} />, run: () => setPanel('agents') },
    { id: 'search.files', group: 'Actions', label: 'Search in files…', hint: 'text or regex across the folder', keywords: 'find in files grep ripgrep search workspace text regex all files', icon: <TextSearch size={15} />, shortcut: `${modKey()}Shift+F`, disabled: !cwd, run: () => openSearch() },
    { id: 'goto.file', group: 'Actions', label: 'Go to file…', hint: 'read-only peek', keywords: 'open file quick open find file view code peek source read', icon: <FileCode2 size={15} />, shortcut: `${modKey()}P`, disabled: !cwd, run: openGoTo },
    ...(peekTarget ? [{ id: 'panel.file', group: 'Actions' as const, label: 'Show code peek', hint: peekTarget.path, keywords: 'file viewer peek code read', icon: <FileCode2 size={15} />, run: () => setPanel('file') }] : []),
    { id: 'panel.mcp', group: 'Actions', label: 'Show MCP servers', icon: <Plug size={15} />, run: () => setPanel('mcp') },
    {
      id: 'notify.inbox',
      group: 'Actions',
      label: 'Show notifications',
      hint: badge ? tn(badge, '{n} new notification', '{n} new notifications') : 'approvals, questions, finished runs',
      keywords: 'notifications inbox bell activity waiting approvals',
      icon: <Bell size={15} />,
      run: () => setInboxTab('activity'),
    },
    { id: 'chats.auto-archive', group: 'Actions', label: 'Auto-archive…', hint: 'Move chats idle for N days to Archived (off by default)', keywords: 'archive idle old tidy clean 自动归档 归档 整理 闲置', icon: <Archive size={15} />, run: () => openAutoArchive() },
    { id: 'presets.pick', group: 'Actions', label: 'Presets…', hint: 'Model, mode, instructions, tools and effort under one name', keywords: 'preset profile agent mode persona review coding docs 预设 切换预设 只读审查 写代码 写文档', icon: <Layers size={15} />, run: () => openPresets({ sessionId: detail?.meta.id, cwd: detail?.meta.cwd ?? cwd ?? undefined }) },
    { id: 'presets.save', group: 'Actions', label: 'Save as preset…', hint: 'This chat’s model, mode, instructions, tools and effort', keywords: 'save preset profile 存为预设 保存预设', icon: <BookmarkPlus size={15} />, disabled: !detail, run: () => openPresets({ sessionId: detail?.meta.id, cwd: detail?.meta.cwd, tab: 'save' }) },
    { id: 'chats.archived', group: 'Actions', label: 'Archived chats…', keywords: 'archive restore 已归档 恢复', icon: <ArchiveRestore size={15} />, run: () => openAutoArchive('archived') },
    { id: 'risk.switches', group: 'Actions', label: 'Risk switches…', hint: 'Full access and other behaviours that are off by default', keywords: 'risk switch full access danger 风险 开关 完整权限', icon: <ShieldAlert size={15} />, run: () => openRiskPanel() },
    { id: 'notify.settings', group: 'Actions', label: 'Notification settings', keywords: 'notifications sound alerts desktop toast', icon: <Bell size={15} />, run: () => setInboxTab('settings') },
    {
      id: 'notify.toggle',
      group: 'Actions',
      label: notify.enabled ? 'Turn system notifications off' : 'Turn system notifications on',
      keywords: 'notifications mute do not disturb',
      icon: notify.enabled ? <BellOff size={15} /> : <Bell size={15} />,
      run: () => setNotify({ ...notify, enabled: !notify.enabled }),
    },
    {
      id: 'notify.sound',
      group: 'Actions',
      label: notify.sound ? 'Mute notification sounds' : 'Unmute notification sounds',
      keywords: 'notifications chime sound audio',
      icon: notify.sound ? <VolumeX size={15} /> : <Volume2 size={15} />,
      run: () => setNotify({ ...notify, sound: !notify.sound }),
    },
    { id: 'usage', group: 'Actions', label: 'Show usage and cost', keywords: 'usage cost spend step limit 步数上限 steps cap', icon: <ChartColumn size={15} />, run: () => setOverlay({ kind: 'usage' }) },
    { id: 'role-models', group: 'Actions', label: 'Sub-agent models', keywords: 'sub-agents subagents roles task model per role settings explore plan review follow main', icon: <Network size={15} />, run: () => setOverlay({ kind: 'roleModels' }) },
    { id: 'memory', group: 'Actions', label: 'Memory & instructions', hint: memoryChip(memory, detail)?.label, keywords: 'memory memories remember forget recall preferences personalization custom instructions agents.md profile about me settings', icon: <Brain size={15} />, run: () => setOverlay({ kind: 'memory' }) },
    {
      id: 'experience',
      group: 'Actions',
      label: readyCount(experience) ? t('Review lessons · {n} ready to approve', { n: readyCount(experience) }) : 'Experience (learned lessons)',
      hint: experience ? (experience.enabled && experience.memoryEnabled ? t('{n} in use', { n: experience.items.filter((i) => i.status === 'active').length }) : 'Off') : undefined,
      keywords: 'review lessons experience lessons learned self-improve evolution rules skills approve candidates retire undo',
      icon: <GraduationCap size={15} />,
      run: () => setOverlay({ kind: 'memory', tab: 'experience' }),
    },
    ...(experience && experience.memoryEnabled
      ? [
          {
            id: 'experience-toggle',
            group: 'Actions' as const,
            label: experience.enabled ? 'Turn experience learning off' : 'Turn experience learning on',
            keywords: 'experience lessons learning self-improve off on disable enable',
            icon: <GraduationCap size={15} />,
            run: () => void client?.setExperienceEnabled(!experience.enabled).then(() => loadExperience(), () => {}),
          },
        ]
      : []),
    { id: 'instructions', group: 'Actions', label: 'Custom instructions', hint: '~/.ode/AGENTS.md', keywords: 'custom instructions system prompt rules preferences agents.md how i like to work', icon: <Brain size={15} />, run: () => setOverlay({ kind: 'memory', tab: 'instructions' }) },
    ...(detail && memory
      ? [
          {
            id: 'memory-session',
            group: 'Actions' as const,
            label: (detail.memory ?? memory.enabled) ? 'Turn memory off for this chat' : 'Turn memory on for this chat',
            keywords: 'memory remember incognito private forget chat session',
            icon: <Brain size={15} />,
            run: () => void setSessionMemory((detail.memory ?? memory.enabled) ? (memory.enabled ? false : null) : memory.enabled ? null : true).catch(() => {}),
          },
        ]
      : []),
    ...(detail && offerNoRemember(memoryChip(memory, detail))
      ? [
          {
            id: 'no-remember',
            group: 'Actions' as const,
            label: noRememberArmed(noRememberFor, detail.meta.id) ? 'Remember the next message as usual' : 'Don’t remember the next message',
            keywords: 'don\'t remember forget off the record private incognito memory suggestion this message once 不要记住',
            icon: <BrainOff size={15} />,
            run: () => toggleNoRemember(),
          },
        ]
      : []),
    ...(detail && experience && (detail.memory ?? memory?.enabled)
      ? [
          {
            id: 'lessons-session',
            group: 'Actions' as const,
            label: chatLessons(detail, experience.enabled, memory?.enabled).on ? 'Turn lessons off for this chat' : 'Turn lessons on for this chat',
            keywords: 'lessons experience learn learning chat session private',
            icon: <GraduationCap size={15} />,
            run: () => void chatLessonsRef.current(detail.meta.id, !chatLessons(detail, experience.enabled, memory?.enabled).on).catch((e: any) => setError(serverError(e?.message ?? String(e)))),
          },
        ]
      : []),
    ...(detail && memory?.enabled && memory.pastChats && detail.memory !== false && !detail.meta.parentId
      ? [
          {
            id: 'pastchats-keep-out',
            group: 'Actions' as const,
            label: detail.meta.keepOutOfPastChats ? 'Let this chat back into past chats' : 'Keep this chat out of past chats',
            keywords: 'past chats look back earlier chats private hide keep out let back in recall memory',
            icon: detail.meta.keepOutOfPastChats ? <Eye size={15} /> : <EyeOff size={15} />,
            run: () => void setKeptOut(detail.meta.id, !detail.meta.keepOutOfPastChats).catch((e: any) => setError(serverError(e?.message ?? String(e)))),
          },
        ]
      : []),
    { id: 'tour', group: 'Actions', label: 'Show the welcome tour', keywords: 'welcome tour onboarding first run getting started intro 引导 新手', icon: <Info size={15} />, run: () => setTour(0) },
    ...(window.agent.diagnostics
      ? [
          { id: 'licenses', group: 'Actions' as const, label: 'Open-source licenses', keywords: 'licenses license notice third party open source apache 许可证 开源 第三方 声明', icon: <Info size={15} />, run: () => setOverlay({ kind: 'about', licenses: true }) },
          { id: 'feedback', group: 'Actions' as const, label: 'Write feedback…', keywords: 'feedback bug report idea suggestion 反馈 建议 问题', icon: <Info size={15} />, run: () => setOverlay({ kind: 'feedback' }) },
          diag?.crashReports
            ? { id: 'crash.off', group: 'Settings' as const, label: 'Crash reports: Off', hint: 'now: kept on this computer', keywords: 'crash report diagnostics privacy 崩溃 报告 隐私', icon: <Info size={15} />, run: () => void window.agent.diagnostics?.set(false) }
            : { id: 'crash.on', group: 'Settings' as const, label: 'Crash reports: Keep on this computer', hint: 'now: off', keywords: 'crash report diagnostics privacy 崩溃 报告 隐私', icon: <Info size={15} />, run: () => void window.agent.diagnostics?.set(true) },
        ]
      : []),
    { id: 'about', group: 'Actions', label: 'About Open Ode Agent', hint: config?.version ? `v${config.version}` : undefined, keywords: 'about version release changelog electron privacy data key', icon: <Info size={15} />, run: () => setOverlay({ kind: 'about' }) },
    { id: 'security', group: 'Actions', label: 'Security & privacy…', hint: 'Intranet mode, outbound allowlist, masking', keywords: 'security privacy enterprise intranet offline allowlist egress network masking redaction 安全 隐私 企业 内网 白名单 出站 脱敏', icon: <ShieldCheck size={15} />, run: () => setOverlay({ kind: 'security' }) },
    { id: 'selfImprove', group: 'Actions', label: 'Self-improvement…', hint: 'Optimize skills and roles, evolve the harness', keywords: 'optimize optimise gepa evolve evolution harness evaluation eval set benchmark self improve 优化 进化 自我改进 评测 评测集', icon: <FlaskConical size={15} />, run: () => setOverlay({ kind: 'selfImprove' }) },
    { id: 'sandbox', group: 'Actions', label: 'Sandbox', hint: sandboxChip(sandbox)?.label, keywords: 'sandbox bubblewrap bwrap seatbelt isolation network offline read-only workspace write security safety settings', icon: <ShieldCheck size={15} />, run: () => setOverlay({ kind: 'sandbox' }) },
    { id: 'codeIndex', group: 'Actions', label: 'Code index', hint: 'Repo map cache: status, rebuild, clear', keywords: 'code index repo map repomap cache rebuild clear reindex symbols outline tree-sitter workers 代码索引 仓库地图 缓存 重建 清除', icon: <Network size={15} />, run: () => setOverlay({ kind: 'codeIndex' }) },
    { id: 'languageServers', group: 'Actions', label: 'Language servers', hint: 'LSP: installed, running, restart, check edits', keywords: 'lsp language server servers diagnostics auto-diagnostics typescript tsserver pyright gopls rust-analyzer clangd jdtls restart stop 语言服务器 诊断 自动诊断 类型错误 重启', icon: <Braces size={15} />, run: () => setOverlay({ kind: 'languageServers' }) },
    { id: 'connections', group: 'Actions', label: 'Open connections', keywords: 'connections providers api key model deepseek openai anthropic gemini qwen kimi glm ollama openrouter', icon: <Plug size={15} />, run: () => setOverlay({ kind: 'connections' }) },
    { id: 'extensions', group: 'Actions', label: 'Open extensions', keywords: 'extensions plugins skills mcp agents marketplace install', icon: <Blocks size={15} />, run: () => setOverlay({ kind: 'extensions' }) },
    { id: 'panel.hooks', group: 'Actions', label: 'Show hooks', icon: <Webhook size={15} />, run: () => setPanel('hooks') },
    { id: 'panel.audit', group: 'Actions', label: 'Show permission decisions', keywords: 'audit log permissions allowed denied approvals who', icon: <ShieldCheck size={15} />, run: () => setPanel('audit') },
    { id: 'panel.permtest', group: 'Actions', label: 'Test a command against the permission rules', keywords: 'permissions rules allow deny ask check try command powershell tool call file edit read web fetch mcp', icon: <ShieldCheck size={15} />, run: () => (setPermViewReq((r) => ({ view: 'rules', n: (r?.n ?? 0) + 1 })), setPanel('audit')) },
    { id: 'panel.skills', group: 'Actions', label: 'Show skills', icon: <Sparkles size={15} />, run: () => setPanel('skills') },
    {
      id: 'review.turn',
      group: 'Actions',
      label: 'Review changes',
      hint: 'this turn · comment on lines',
      keywords: 'diff review comment code changes turn',
      icon: <FileDiff size={15} />,
      run: () => detail && setOverlay({ kind: 'review', scope: 'turn' }),
    },
    { id: 'review.session', group: 'Actions', label: 'Review all session changes', keywords: 'diff review comment code changes session', icon: <FileDiff size={15} />, run: () => detail && setOverlay({ kind: 'review', scope: 'session' }) },
    { id: 'review.tree', group: 'Actions', label: 'Review working tree', hint: 'vs git HEAD', keywords: 'diff review comment git uncommitted', icon: <FileDiff size={15} />, run: () => detail && setOverlay({ kind: 'review', scope: 'tree' }) },
    { id: 'panel.git', group: 'Actions', label: 'Show git changes', hint: chip ? `${chip.label}${chip.dirty ? ` · ${t('{n} changed', { n: chip.dirty })}` : ''}` : t('not a repo'), keywords: 'source control status stage diff branch', icon: <GitBranch size={15} />, run: () => setPanel('git') },
    { id: 'git.commit', group: 'Actions', label: 'Commit changes…', keywords: 'git commit message', icon: <GitBranch size={15} />, run: () => (setPanel('git'), setGitFocus((n) => n + 1)) },
    { id: 'wt.new', group: 'Actions', label: 'New task in a worktree…', keywords: 'git worktree branch parallel task isolate', icon: <FolderGit2 size={15} />, disabled: !git, run: () => (setPanel('git'), setWtNewKey((n) => n + 1)) },
    { id: 'git.draft', group: 'Actions', label: 'Draft commit message with AI', keywords: 'git commit ai generate message', icon: <Sparkles size={15} />, run: () => (setPanel('git'), setGitDraftKey((n) => n + 1)) },
    {
      id: 'sidebar.toggle',
      group: 'Actions',
      label: side.rail ? (sidePref === 'rail' ? 'Expand sidebar' : 'Show sessions list') : 'Collapse sidebar to icons',
      hint: side.why === 'auto' ? 'The window is narrow, so the list floats over the chat' : undefined,
      keywords: 'sidebar rail sessions hide show collapse expand',
      icon: <PanelLeft size={15} />,
      shortcut: `${modKey()}B`,
      run: () => toggleSidebar(),
    },
    ...(sidePref !== 'auto'
      ? [{ id: 'sidebar.auto', group: 'Settings' as const, label: 'Sidebar: fold automatically in narrow windows', keywords: 'sidebar rail auto collapse', icon: <PanelLeft size={15} />, run: () => setSidePref('auto') }]
      : []),
    { id: 'panel.toggle', group: 'Actions', label: 'Toggle side panel', icon: <PanelRight size={15} />, shortcut: `${modKey()}.`, run: () => setPanel((p) => (p ? null : 'plan')) },
    {
      id: 'rewind',
      group: 'Actions',
      label: 'Rewind last message',
      hint: 'Undo the agent\'s file changes and/or the conversation since your last message',
      keywords: 'undo checkpoint restore revert',
      icon: <History size={15} />,
      disabled: !detail || state.busy || lastUserIndex === undefined,
      run: () => lastUserIndex !== undefined && setOverlay({ kind: 'rewind', index: lastUserIndex }),
    },
    // every message / step you can go back to, and the restore points
    { id: 'rewind.timeline', group: 'Actions', label: 'Rewind timeline', hint: 'Every message and step you can go back to, with diffs, and the restore points (undo / redo)', keywords: 'timeline history rewind undo redo restore checkpoint 时间线 时光倒流', icon: <Milestone size={15} />, disabled: !detail, run: () => setOverlay({ kind: 'timeline' }) },
    {
      id: 'fork',
      group: 'Actions',
      label: 'Fork conversation',
      hint: 'Copy this conversation into a new session and continue there',
      keywords: 'branch copy duplicate fork',
      icon: <GitFork size={15} />,
      disabled: !detail || state.busy || !detail.messages.length && !state.items.length,
      run: () => void forkAt(),
    },
    {
      id: 'fork.last',
      group: 'Actions',
      label: 'Fork before last message',
      hint: 'New session with the history before your last message; the message goes into the composer',
      keywords: 'branch retry edit fork',
      icon: <GitFork size={15} />,
      disabled: !detail || lastUserIndex === undefined,
      run: () => lastUserIndex !== undefined && void forkAt(lastUserIndex),
    },
    ...(() => {
      const cur = detail && sessions.find((s) => s.id === detail.meta.id)
      if (!cur) return []
      const id = cur.id
      return [
        { id: 'session.rename', group: 'Actions' as const, label: 'Rename session', shortcut: 'F2', keywords: 'title name', icon: <Pencil size={15} />, run: () => setRenaming(id) },
        cur.pinnedAt
          ? { id: 'session.unpin', group: 'Actions' as const, label: 'Unpin session', icon: <PinOff size={15} />, run: () => void sessionAction(id, 'unpin') }
          : { id: 'session.pin', group: 'Actions' as const, label: 'Pin session to top', keywords: 'favorite star', icon: <Pin size={15} />, run: () => void sessionAction(id, 'pin') },
        cur.archivedAt
          ? { id: 'session.unarchive', group: 'Actions' as const, label: 'Restore session from archive', icon: <ArchiveRestore size={15} />, run: () => void sessionAction(id, 'unarchive') }
          : { id: 'session.archive', group: 'Actions' as const, label: 'Archive session', keywords: 'hide', icon: <Archive size={15} />, run: () => void sessionAction(id, 'archive') },
        { id: 'session.export-md', group: 'Actions' as const, label: 'Export session as Markdown…', keywords: 'save share download md', icon: <FileText size={15} />, run: () => void sessionAction(id, 'export-md') },
        { id: 'session.export-json', group: 'Actions' as const, label: 'Export session as JSON…', keywords: 'save backup download', icon: <FileJson size={15} />, run: () => void sessionAction(id, 'export-json') },
    { id: 'session.find', group: 'Actions' as const, label: 'Find in session', hint: `${modKey()}F`, keywords: 'search transcript messages', icon: <Search size={15} />, run: () => openFind() },
    { id: 'session.copy-md', group: 'Actions' as const, label: 'Copy session as Markdown', keywords: 'clipboard share', icon: <Copy size={15} />, run: () => void sessionAction(id, 'copy-md') },
      ]
    })(),
    { id: 'keys', group: 'Actions', label: 'Keyboard shortcuts', icon: <Keyboard size={15} />, shortcut: '?', run: () => setOverlay({ kind: 'keys' }) },
    ...PLAN_MODES.map((m, i) => ({
      id: `plan.execute.${m.mode}`,
      group: 'Actions' as const,
      label: i === 0 ? 'Execute plan' : t('Execute plan: {mode}', { mode: t(m.label) }),
      hint: m.hint,
      icon: <Play size={15} />,
      keywords: `Execute plan: ${m.label} plan run implement start`,
      disabled: !planWaiting || state.busy,
      run: () => void executePlan(m.mode),
    })),
    ...(config?.modes ?? []).map((m) => ({
      id: `mode.${m}`,
      group: 'Settings' as const,
      label: t('Mode: {mode}', { mode: MODE_LABEL[m] ?? m }),
      hint: MODE_HINT[m],
      icon: MODE_ICON[m],
      // The composer opens the palette with literal Mode: and Model: queries in both locales.
      keywords: `Mode: ${MODE_LABELS[m] ?? m} permission mode`,
      disabled: !detail,
      run: () => setMode(m),
    })),
    { id: 'theme.dark', group: 'Settings', label: 'Theme: Dark', icon: <Moon size={15} />, keywords: 'appearance color', run: () => theme.set('dark') },
    { id: 'theme.light', group: 'Settings', label: 'Theme: Light', icon: <Sun size={15} />, keywords: 'appearance color', run: () => theme.set('light') },
    { id: 'theme.system', group: 'Settings', label: 'Theme: Match system', icon: <Monitor size={15} />, keywords: 'appearance color auto', run: () => theme.set('system') },
    // UI language
    ...(['system', ...LOCALES] as LangPref[]).map((l) => ({
      id: `lang.${l}`,
      group: 'Settings' as const,
      label: `${t('Language')}: ${l === 'system' ? t('Match system') : LOCALE_NAME[l]}`,
      hint: lang.pref === l ? t('current') : l === 'system' ? LOCALE_NAME[lang.system] : undefined,
      keywords: 'language locale 语言 中文 chinese english 英文 界面 ui translate',
      icon: <Languages size={15} />,
      run: () => lang.set(l),
    })),
    // which language the agent replies in
    ...REPLY_CHOICES.map((c) => ({
      id: `reply.${c}`,
      group: 'Settings' as const,
      label: `${t('Agent replies')}: ${replyChoiceLabel(c)}`,
      hint: replySetting(reply) === c ? t('current') : c === 'auto' && lang.locale !== 'en' ? LOCALE_NAME[lang.locale] : undefined,
      keywords: 'reply replies answer language 回复 回答 语言 中文 chinese english 英文 agent',
      icon: <Languages size={15} />,
      disabled: !client,
      run: () => pickReply(c),
    })),
    { id: 'diff.unified', group: 'Settings', label: 'Diff layout: Unified', icon: <ListChecks size={15} />, run: () => setDiffMode('unified') },
    { id: 'diff.split', group: 'Settings', label: 'Diff layout: Side by side', icon: <ListChecks size={15} />, run: () => setDiffMode('split') },
    ...(config?.providers ?? [])
      .filter((p) => p.available && p.id !== 'mock')
      .flatMap((p) => p.models.map((m) => ({ id: `model.${p.id}.${m}`, group: 'Settings' as const, label: t('Model: {model}', { model: m }), keywords: `Model: ${m}`, hint: p.label ?? p.id, icon: <CommandIcon size={15} />, disabled: state.busy, run: () => setModel(`${p.id}|${m}`) }))),
    ...thinkLevels.map((l) => ({
      id: `think.${l}`,
      group: 'Settings' as const,
      label: `Thinking: ${THINKING_INFO[l].label}`,
      hint: THINKING_INFO[l].description,
      keywords: 'reasoning effort think /think',
      icon: <Brain size={15} />,
      disabled: state.busy,
      run: () => setThinking(l),
    })),
    ...sessions.map((s) => ({
      id: `s.${s.id}`,
      group: 'Sessions' as const,
      label: s.title || 'New session',
      hint: projectName(s.cwd),
      keywords: s.cwd,
      icon: <MessageSquare size={15} />,
      run: () => client && open(client, s.id),
    })),
    ...(skills?.list ?? []).map((s) => ({
      id: `sk.${s.name}`,
      group: 'Skills' as const,
      label: s.name,
      hint: s.description.slice(0, 70),
      keywords: s.description,
      icon: <Sparkles size={15} />,
      disabled: !detail,
      run: () => {
        setDraft((d) => `Use the ${s.name} skill to ${d}`)
        setTimeout(() => composer.current?.focus(), 30)
      },
    })),
    ...(mcp?.data?.servers ?? []).flatMap((sv) =>
      sv.tools.map((t) => ({ id: `mcp.${t.name}`, group: 'MCP tools' as const, label: `${sv.name} › ${t.tool}`, hint: t.description?.split('\n')[0]?.slice(0, 60), keywords: t.description, icon: <Plug size={15} />, run: () => setPanel('mcp') })),
    ),
  ]
  return c}
