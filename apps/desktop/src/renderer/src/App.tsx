import { AgentClient, applyEvent, emptyState, goalRunning, historyToItems, isAlreadyAnswered, planGraph, planPending, withStepPause, withHistory, type ChatItem, type ChatState, type Subscription, bindSessionStream } from '@ode/client'
import { ruleFileLabel, type OutsideRulesEvent } from './lib/perm-rules'
import type { ConfigResponse, HooksResponse, McpResponse, PluginsResponse, PermissionAnswerBody, QuestionAnswerBody, SessionDetail, SessionSummary, SkillSummary, WireEvent } from '@ode/server'
import {
  Blocks, Brain, CircleAlert, CircleCheck, Command as CommandIcon, FileCode2, FolderGit2,GitBranch, Keyboard, Languages, ListChecks, MessageCircleQuestionMark, Monitor, Moon, Network, Pin, Plug,
  ShieldCheck, Sparkles, Sun, TextSearch, Webhook, X,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { type ToolItem } from './lib/group'
import { localizeCommands } from './lib/command-names'
import { builtinCommands, parseSlash, skillPrompt, type PathEntry, type SlashCommand } from './lib/picker'
// pages and dialogs load on first use (not parsed before the first paint)
import { ConnectionsPage, ExtensionsPage, GitPanel, ReviewDialog, RoleModelsPage, SandboxPage, CodeIndexPage, LanguageServersPage, SecuritySettingsPage, SelfImprovePage, UsageDialog } from './ui/LazyPages'
import { SideChatPanel } from './ui/SideChat'
import { sideCount, sideDelta, sideDone, sideFail, sideHistory, sideStart, sideToComposer, type SideMsg } from './lib/side-chat'
import { Composer, MODE_HINT, MODE_ICON, MODE_LABEL, type ComposerHandle } from './ui/Composer'
import { SaveAsSkillDialog } from './ui/SaveAsSkill'
import { RiskSwitchesHost } from './ui/RiskSwitches'
import { ensureRiskSwitch } from './lib/risk'
import type { DiffMode } from './ui/Diff'
import { useTheme, modKey } from './ui/hooks'
import { Kbd, Menu } from './ui/Menu'
import { t, LOCALE_NAME } from './i18n'
import { serverError } from './lib/core-text'
import { languageMenuItems, parseLangMenuId, replySummary, type ReplyChoice } from './lib/reply-language'
import { useLocale } from './i18n/react'
import { Palette, ShortcutSheet, type Command } from './ui/Palette'
import { FilePeekPanel, GoToFile, PeekCtx } from './ui/FilePeek'
import { pushPeek, type PeekHistory, type PeekTarget } from './lib/file-refs'
import { editKey } from './lib/peek-tools'
import { emptySearch, handOff, searchContextPref, type SearchState } from './lib/search'
import { SearchPanel } from './ui/Search'
import { McpPanel, PlanPanel, SkillsPanel, type PanelId } from './ui/Panels'
import { projectName, Sidebar } from './ui/Sidebar'
import { chatSourceForSkill } from './lib/skills-library'
import { relayLabel } from './lib/vision-relay'
import { ToolImageContext, cachedLoader, type ToolImageSource } from './ui/ToolImages'
import { ThreadRowList } from './ui/ThreadRows'
import { PastChatOpenContext, StepEditsCtx, type Decision } from './ui/Tool'
import { editsByFile, stepDiagLinks } from './lib/step-diag'
import { baseName } from './lib/paths'
import { resolvePastChatId } from './lib/past-chats'
import { SessionStart, Welcome, type WorkspaceState } from './ui/Welcome'
import type { Starter } from '@ode/core'
import { PlanReadyBar } from './ui/PlanDoc'
import { latestPlanId } from './lib/plan-doc'
import type { ExperienceResponse, MemoryResponse, PlanExecuteMode, SandboxResponse, StartGoalBody } from '@ode/server'
import { GoalDialog, GoalStrip } from './ui/Goal'
import { draftFromGoal, emptyGoalDraft, goalDefaultMode, type GoalDraft } from './lib/goal'
import { AgentsPanel, AgentTranscript } from './ui/Agents'
import { awaitingChildren } from './lib/agents'
import { useAppPermissionAudit, useAppSubAgents } from './ui/app-subagents'
import { HooksPanel, hooksBadge } from './ui/HooksView'
import { PermissionsPanel } from './ui/Audit'
import { auditBadge, exportNotice } from './lib/audit-panel'
import { JobsChip } from './ui/Jobs'
import { HelpersChip } from './ui/Helpers'
import { helperIds } from './lib/helpers'
import { InterruptedBar } from './ui/InterruptedBar'
import { useModeLayout } from './ui/use-mode-layout'
import { continueText, showInterrupted } from './lib/interrupted'
import { seedSettings } from './lib/settings-notice'
import { AboutPage } from './ui/About'
import { DiagnosticsSection, FeedbackDialog, OnboardingTour, useDiagnostics } from './ui/Onboarding'
import { LicensesSection } from './ui/Licenses'
import { DataFolderSection } from './ui/DataFolder'
import { loadTour, saveTour, shouldAutoTour } from './lib/onboarding'
import { MemoryPage, type MemoryTab } from './ui/Memory'
import { memoryChip, memoryRefreshKey } from './lib/memory'
import { noRememberArmed, offerNoRemember } from './lib/no-remember'
import { RefineCard, type RefineCardState } from './ui/RefineCard'
import { chatLessons, experienceRefreshKey, experienceChipsKey, lessonsSwitchValue, readyCount, withChatLessons, withLessons } from './lib/experience'
import { isEscalation, sandboxChip } from './lib/sandbox'
import { OPEN_CONNECTIONS } from './ui/Welcome'
import type { ExtCategory } from './lib/extensions'
import type { DraftComment } from './ui/Review'
import { reviewPoints } from './lib/review'
import type { ReplyLanguageResponse, ReviewScope } from '@ode/server'
import { QueuePanel } from './ui/Queue'
import type { Delivery } from './lib/queue'
import { attentionText } from './lib/attention'
import { BellButton, Inbox, type InboxTab } from './ui/Inbox'
import { PanelTabs, useContentWidth, type PanelTab } from './ui/Topbar'
import { crumbTitleTip, planTopbar, textW } from './lib/topbar'
import { defaultPick, newSessionPlugins, pickChip, pickNotice, pickRows, samePick, saveDefaultPick, type PluginPick } from './lib/session-plugins'
import { SessionPlugins } from './ui/SessionPlugins'
import { NOTIFY_KEY, badgeCount, activityNotice, loadSecretHints, rememberNotice, badgeTitle, chimeFor, inboxApply, inboxClear, inboxOpen, inboxReadAll, parseNotifySettings, playChime, sessionMarks, waitingList, type InboxItem, type NotifySettings, type SystemNotice } from './lib/notify'
import { bellCount, useWaitingBell } from './ui/app-waiting'
import { forkOrigin, forkPoints } from './lib/fork'
import type { SessionAction } from './lib/sessions'
import { FindBar } from './ui/FindBar'
import { stepMatch } from './lib/find'
import type { MessageMatch } from '@ode/core'
import type { GitStatus } from '@ode/server'
import { branchChip, projectLine, sameGit } from './lib/git'
import { usePanelResize } from './ui/PanelResize'
import { collapsePref, expandAction, parseSidebarPref, planSidebar, SIDEBAR_PREF_KEY, type SidebarPref } from './lib/sidebar'
import { worktreeChip } from './lib/worktrees'
import { admitFiles, toWire, type Attachment } from './lib/attachments'
import { readAttachment } from './ui/Attachments'
import { effectiveLevel, levelsFor, THINKING_INFO, type Thinking as ThinkingLevel } from './lib/thinking'
import { newChatPick } from './lib/effort-memory'
import { applyModelSwitch, applyThinkingSwitch, reconcilePickAfterConnectionsChange, slashModelOptions } from './lib/model-switch'
import { useNewChatPick } from './ui/use-new-chat-pick'
import { buildAppCommands } from './ui/app-commands'
import { buildChatRenderers } from './ui/app-chat-items'
import { useAppFindShortcuts } from './ui/app-find-shortcuts'
import { CodeMapStatus } from './ui/CodeMapStatus'
import { appRewind } from './ui/app-rewind'
import { ForkBanner } from './ui/ForkBanner'
import { SessionsSetAsideNote } from './ui/SessionsSetAside'
import { TimelineButton } from './ui/Timeline'
import { composePromptWithFiles, partitionComposerFiles, readDroppedDocFile, useSessionDrafts } from './lib/session-drafts'
import { createRafEventBatcher, stepRewindRefreshKey, structuralItemsKey, useCachedGroupRows, useStickyStreamScroll, type RafEventBatcher } from './lib/stream-memo'
import { useKeyUnlockConfigSync } from './lib/key-unlock-sync'
import { learnChanged, learningOf } from './lib/learning-sync'
import { precedingUserTurn, rewindAndResend } from './lib/turn-actions'

type Action = { t: 'event'; e: WireEvent } | { t: 'reset'; s: ChatState } | { t: 'history'; items: ChatItem[] } | { t: 'context'; context: ChatState['context'] }
const reducer = (s: ChatState, a: Action) => (a.t === 'reset' ? a.s : a.t === 'history' ? withHistory(s, a.items) : a.t === 'context' ? { ...s, context: a.context } : applyEvent(s, a.e))
const LAST = 'agent.lastSession'
const DIFF = 'agent.diffMode'
const short = (p: string, home?: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p)

/** an OS notification through the main process (click → focus + open the session), or the web API as a fallback */
function showSystemNotice(n: SystemNotice, silent: boolean, onClick: (sessionId: string) => void) {
  const bridge = window.agent?.notify
  if (bridge) return void bridge.show({ title: n.title, body: n.body, sessionId: n.sessionId || undefined, silent, ...(n.tag ? { tag: n.tag } : {}) }).catch(() => {})
  if (typeof Notification === 'undefined' || Notification.permission === 'denied') return
  try {
    const w = rememberNotice(n.tag, new Notification(n.title, { body: n.body, silent, ...(n.tag ? { tag: n.tag } : {}) })) // withdrawn once answered
    w.onclick = () => (window.focus(), n.sessionId && onClick(n.sessionId))
  } catch {
    /* notifications unavailable */
  }
}

const PEEK_RECENT = 'agent.peek.recent'
function peekRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(PEEK_RECENT) ?? '[]')
  } catch {
    return []
  }
}

export function App() {
  const theme = useTheme()
  const lang = useLocale()
  const [client, setClient] = useState<AgentClient>()
  const [config, setConfig] = useState<ConfigResponse>()
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  // the first-run tour (step shown, or null) and the local crash-report / feedback state
  const [tour, setTour] = useState<number | null>(null)
  const diag = useDiagnostics()
  const tourStep = (n: number) => (setTour(n), saveTour(localStorage, { ...loadTour(localStorage), step: n }))
  const closeTour = (how: 'done' | 'skip') => {
    setTour(null)
    saveTour(localStorage, { ...loadTour(localStorage), done: new Date().toISOString(), ...(how === 'skip' ? { skipped: true } : {}) })
  }
  const [detail, setDetail] = useState<SessionDetail>()
  const [state, dispatch] = useReducer(reducer, undefined, emptyState)
  const structKey = useMemo(() => structuralItemsKey(state.items), [state.items])
  const [error, setError] = useState<string>()
  // success notice (export saved, copied, archived …); fades by itself
  const [notice, setNotice] = useState<string>()
  const [renaming, setRenaming] = useState<string>()
  const viewRef = useRef<string | undefined>(undefined)
  const { draft, setDraft, setShownDraft, attachments, setAttachments, files: attachedFiles, setFiles: setAttachedFiles, switchTarget, migrateHomeDraft, dropSession } = useSessionDrafts(detail?.meta.id, viewRef)
  // the chat whose next message goes out with "Don't remember this message" on (one message, then it resets)
  const [noRememberFor, setNoRememberFor] = useState<string | null>(null)
  const attachSeq = useRef(0)
  const [saveAsSkill, setSaveAsSkill] = useState<{ text: string } | null>(null)
  const [pick, setPick] = useState<{ provider: string; model: string; thinking?: ThinkingLevel | null }>()
  const newPick = useNewChatPick({ config, home: !detail, pick, setPick })
  const { refreshKeysConfig, ensureModelsUnlocked } = useKeyUnlockConfigSync({ client, hasDetail: !!detail, pick, setConfig, setPick })
  const subRef = useRef<Subscription | undefined>(undefined)
  const batcherRef = useRef<RafEventBatcher<WireEvent> | undefined>(undefined)
  const closeStream = () => {
    batcherRef.current?.cancel()
    batcherRef.current = undefined
    subRef.current?.close()
    subRef.current = undefined
  }
  /** bumps on every open/home so a slower getSession cannot clobber a newer view */
  const openGen = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const composerWrap = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const stick = useRef(true)
  const threadRef = useRef<HTMLDivElement>(null)
  // find in session (Mod+F or a sidebar search hit)
  const [find, setFind] = useState<{ sid: string; q: string; index?: number; matches?: MessageMatch[]; cur: number; loading?: boolean; focus: number }>()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SessionSummary[]>()
  const [panel, setPanel] = useState<PanelId | null>(null)
  const panelRef = useRef<PanelId | null>(null)
  panelRef.current = panel
  // the last outside edit of a chat's permission rules (the Permissions panel's Rules view shows it)
  const [rulesEvent, setRulesEvent] = useState<{ sid: string; seq: number; e: OutsideRulesEvent }>()
  const rulesSeq = useRef(0)
  const resize = usePanelResize(panel)
  // the sidebar folds to an icon rail in narrow windows (or when you collapse it)
  const [sidePref, setSidePrefRaw] = useState<SidebarPref>(() => parseSidebarPref(localStorage.getItem(SIDEBAR_PREF_KEY)))
  const [peek, setPeek] = useState(false)
  const [searchFocus, setSearchFocus] = useState(0)
  const [winW, setWinW] = useState(() => window.innerWidth)
  useEffect(() => {
    const r = () => setWinW(window.innerWidth)
    window.addEventListener('resize', r)
    return () => window.removeEventListener('resize', r)
  }, [])
  const side = planSidebar({ windowW: winW, panel: !!panel, pref: sidePref })
  const setSidePref = (p: SidebarPref) => (localStorage.setItem(SIDEBAR_PREF_KEY, p), setSidePrefRaw(p), setPeek(false))
  useEffect(() => {
    if (!side.rail) setPeek(false)
  }, [side.rail])
  function toggleSidebar(search = false) {
    if (!side.rail) return search ? setSearchFocus((n) => n + 1) : setSidePref(collapsePref({ windowW: winW, panel: !!panel }))
    if (peek && !search) return setPeek(false)
    const a = expandAction({ windowW: winW, panel: !!panel, pref: sidePref })
    if (a === 'peek') setPeek(true)
    else setSidePref(a.pref)
    if (search) setSearchFocus((n) => n + 1)
  }
  const [mcp, setMcp] = useState<{ cwd: string; data?: McpResponse; error?: string }>()
  const [skills, setSkills] = useState<{ cwd: string; list: SkillSummary[]; sid?: string; pick?: string }>()
  // installed plugins for the folder (the per-session picker) and a PATCH in flight
  const [plugins, setPlugins] = useState<{ cwd: string; data: PluginsResponse }>()
  const [pickSaving, setPickSaving] = useState(false)
  const [pickDefaultTick, setPickDefaultTick] = useState(0)
  const [restarting, setRestarting] = useState<string>()
  const [hooks, setHooks] = useState<{ cwd: string; data?: HooksResponse; error?: string }>()
  const [hooksBusy, setHooksBusy] = useState(false)
  // full git status from the server (header chip, Git tab badge, Git panel); undefined while loading
  const [git, setGit] = useState<GitStatus | null | undefined>(undefined)
  const [gitFocus, setGitFocus] = useState(0)
  // fill the composer and focus it; the user reads and sends (never auto-sent)
  const prefill = (text: string) => {
    setDraft(text)
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('.composer textarea')
      ta?.focus()
      ta?.setSelectionRange(text.length, text.length)
    })
  }
  // side chat: per-session threads in memory only (never saved, never added to the chat)
  const [sideThreads, setSideThreads] = useState<Record<string, SideMsg[]>>({})
  const sideAborts = useRef(new Map<string, AbortController>())
  const setSide = (sid: string, f: (m: SideMsg[]) => SideMsg[]) => setSideThreads((all) => ({ ...all, [sid]: f(all[sid] ?? []) }))
  const askSide = async (sid: string, question: string) => {
    if (!client) return
    const history = sideHistory(sideThreads[sid] ?? [])
    const id = `side-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const ac = new AbortController()
    sideAborts.current.set(sid, ac)
    setSide(sid, (m) => sideStart(m, question, id))
    try {
      const r = await client.sideChat(sid, { question: question.trim(), history }, { signal: ac.signal, onDelta: (d) => setSide(sid, (m) => sideDelta(m, id, d)) })
      setSide(sid, (m) => sideDone(m, id, r))
    } catch (e) {
      setSide(sid, (m) => sideFail(m, id, e instanceof Error ? e.message : String(e)))
    } finally {
      if (sideAborts.current.get(sid) === ac) sideAborts.current.delete(sid)
    }
  }
  const [gitDraftKey, setGitDraftKey] = useState(0)
  const [wtNewKey, setWtNewKey] = useState(0)
  const [workspace, setWorkspace] = useState<WorkspaceState>()
  const [overlay, setOverlay] = useState<null | { kind: 'security' } | { kind: 'palette'; q?: string } | { kind: 'keys' } | { kind: 'rewind'; index: number; /** a tool call id */ step?: string } | { kind: 'timeline' } | { kind: 'usage' } | { kind: 'extensions'; cat?: ExtCategory; library?: boolean } | { kind: 'connections' } | { kind: 'roleModels' } | { kind: 'review'; scope: ReviewScope; index?: number; path?: string } | { kind: 'goal'; draft: GoalDraft } | { kind: 'sandbox' } | { kind: 'codeIndex' } | { kind: 'languageServers' } | { kind: 'memory'; tab?: MemoryTab } | { kind: 'goToFile' } | { kind: 'about'; licenses?: boolean } | { kind: 'feedback'; from?: 'about' } | { kind: 'selfImprove'; tab?: 'optimize' | 'evolve' | 'evalsets'; target?: string }>(null)
  // which language the agent replies in; the server learns the interface language from us
  const [reply, setReply] = useState<ReplyLanguageResponse>()
  useEffect(() => {
    if (client) void client.setReplyLanguage({ uiLocale: lang.locale }, detail?.meta.cwd).then(setReply, () => {})
  }, [client, lang.locale, detail?.meta.cwd])
  const pickReply = (v: ReplyChoice) => {
    if (!client) return
    void client.setReplyLanguage({ replyLanguage: v }, detail?.meta.cwd).then(
      (r) => (setReply(r), setNotice(t('Agent replies: {name}', { name: replySummary(r, lang.locale) }))),
      (e) => setError(e.message),
    )
  }
  // review comments not yet sent, per session (kept while the dialog is closed)
  const [reviewNotes, setReviewNotes] = useState<Record<string, DraftComment[]>>({})
  const [diffMode, setDiffModeState] = useState<DiffMode>(() => (localStorage.getItem(DIFF) === 'split' ? 'split' : 'unified'))
  const setDiffMode = (m: DiffMode) => (setDiffModeState(m), localStorage.setItem(DIFF, m))
  // notifications. Every session's activity (not just the open one) feeds the inbox, the sidebar and OS notifications.
  const [notify, setNotifyState] = useState<NotifySettings>(() => parseNotifySettings(localStorage.getItem(NOTIFY_KEY)))
  const setNotify = (n: NotifySettings) => (setNotifyState(n), localStorage.setItem(NOTIFY_KEY, JSON.stringify(n)))
  const [inbox, setInbox] = useState<InboxItem[]>([])
  const [inboxTab, setInboxTab] = useState<InboxTab | null>(null)
  const closeInbox = useCallback(() => setInboxTab(null), [])
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  // quick-ask window → open session or shortcut sheet
  useEffect(() => {
    const qa = window.agent?.quickAsk
    if (!qa) return
    const offs = [
      qa.onOpenSession((id) => { if (client) void open(client, id) }),
      qa.onShortcuts(() => setOverlay({ kind: 'keys' })),
    ]
    return () => offs.forEach((off) => off())
    // open is stable enough for quick-ask actions; client gates session open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  useEffect(() => {
    const o = () => setOverlay({ kind: 'connections' })
    window.addEventListener(OPEN_CONNECTIONS, o)
    return () => window.removeEventListener(OPEN_CONNECTIONS, o)
  }, [])
  // connect to the local server
  useEffect(() => {
    window.agent
      .serverInfo()
      .then(async ({ url, token }) => {
        const c = new AgentClient(url, token)
        const cfg = await c.config()
        setConfig(cfg)
        setClient(c)
        // feat/model-picker + new chats start with the last model + effort picked on this device
        const start = newChatPick(localStorage, cfg.providers, cfg.defaultProvider)
        if (start) setPick(start)
        const list = await c.listSessions()
        setSessions(list)
        void window.agent.diagnostics?.state().then((d) => {
          const saved = loadTour(localStorage)
          if (shouldAutoTour(saved, d.onboardingAuto, list.length)) setTour(saved.step)
        }, () => {})
        const last = localStorage.getItem(LAST)
        const reopen = list.find((s) => s.id === last) ?? list[0]
        if (reopen) await open(c, reopen.id)
      })
      .catch((e) => setError(String(e?.message ?? e)))
    return () => closeStream()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { waitingNow, loadWaiting } = useWaitingBell(client) // the bell's 待处理 = /api/waiting, reloaded with the list below
  const refreshList = useCallback(async (c = client) => c && (void loadWaiting(c), setSessions(await c.listSessions())), [client, loadWaiting])

  // the server-wide activity stream (reconnects); background sessions update the sidebar and notify
  const openRef = useRef<(id: string) => void>(() => {})
  useEffect(() => {
    if (!client) return
    let sub: Subscription | undefined
    let stop = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let pending: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(pending)
      pending = setTimeout(() => void refreshList(client).catch(() => {}), 120)
    }
    const connect = () => {
      sub = client.activity(
        (e) => {
          const ctx = { viewing: viewRef.current, focused: document.hasFocus() }
          setInbox((items) => inboxApply(items, e, ctx))
          refresh()
          if (e.kind === 'secrets') refreshKeysConfig(client)
          const s = notifyRef.current
          const chime = chimeFor(e, s, ctx)
          if (chime) playChime(chime, s.volume)
          const n = activityNotice(e, s, ctx, projectName) // + an answered request's notice withdrawn
          if (n) showSystemNotice(n, !!chime || !s.sound, (id) => openRef.current(id))
        },
        { onOpen: () => (refresh(), void loadSecretHints(client)) }, // vault-only keys masked on screen
      )
      sub.done.catch(() => {}).finally(() => {
        if (!stop) retry = setTimeout(connect, 2000)
      })
    }
    connect()
    const off = window.agent?.notify?.onClick((id) => openRef.current(id))
    return () => {
      stop = true
      clearTimeout(retry)
      clearTimeout(pending)
      sub?.close()
      off?.()
    }
  }, [client, refreshList])

  // sidebar search (debounced; titles, folders and message text in SQLite)
  useEffect(() => {
    if (!client) return
    const q = query.trim()
    if (!q) return setHits(undefined)
    const t = setTimeout(() => client.searchSessions(q).then(setHits, (e) => setError(e.message)), 180)
    return () => clearTimeout(t)
  }, [query, client, sessions])

  const newHere = () => (cwd ? newSession(cwd) : undefined)

  function goHome() {
    openGen.current += 1
    viewRef.current = undefined
    switchTarget(undefined)
    closeStream()
    setFind(undefined)
    setDetail(undefined)
    dispatch({ t: 'reset', s: emptyState() })
    localStorage.removeItem(LAST)
  }

  async function removeSession(id: string) {
    if (!client) return
    try {
      await client.deleteSession(id)
      dropSession(id)
      const list = await client.listSessions()
      setSessions(list)
      if (detail?.meta.id === id) {
        openGen.current += 1
        viewRef.current = undefined
        switchTarget(undefined)
        closeStream()
        setDetail(undefined)
        dispatch({ t: 'reset', s: emptyState() })
        if (list[0]) await open(client, list[0].id)
      }
    } catch (e: any) {
      setError(e.message)
    }
  }

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(undefined), 3500)
    return () => clearTimeout(t)
  }, [notice])

  async function renameSession(id: string, title: string) {
    if (!client) return
    // optimistic: the row shows the new title right away
    setSessions((list) => list.map((s) => (s.id === id ? { ...s, title } : s)))
    try {
      await client.rename(id, title)
    } catch (e: any) {
      setError(t('Could not rename: {error}', { error: e?.message ?? e }))
    }
    await refreshList(client)
  }

  /** keep a chat out of past chats / let it back in; the open chat's detail and the list follow */
  async function setKeptOut(id: string, keep: boolean) {
    if (!client) return
    const title = sessions.find((s) => s.id === id)?.title || (detail?.meta.id === id ? detail.meta.title : undefined) || t('session')
    const d = await client.keepOutOfPastChats(id, keep)
    setDetail((cur) => (cur && cur.meta.id === id ? d : cur))
    setNotice(keep ? t('“{title}” is kept out of past chats. Other chats can’t look back at it.', { title }) : t('“{title}” is back in past chats. Other chats can look back at it again.', { title }))
    await refreshList(client)
  }

  /** lessons on/off for one chat (matching the setting goes back to following it); the open chat's detail and the list follow */
  async function setChatLessons(id: string, on: boolean | null) {
    if (!client) return
    const title = sessions.find((s) => s.id === id)?.title || (detail?.meta.id === id ? detail.meta.title : undefined) || t('session')
    const d = await client.setChatLearning(id, { experience: on === null ? null : lessonsSwitchValue(on, experience?.enabled ?? true) })
    setDetail((cur) => (cur && cur.meta.id === id ? d : cur))
    setNotice(on === null ? t('“{title}” follows your lessons setting again.', { title }) : on ? t('Lessons are on for “{title}”.', { title }) : t('Lessons are off for “{title}”. The agent won’t propose lessons there and approved ones aren’t used.', { title }))
    await refreshList(client)
  }
  const chatLessonsRef = useRef(setChatLessons)
  chatLessonsRef.current = setChatLessons

  /** "Open" on a past-chat card (transcript rows, Memory page): short ids resolve against the chat list */
  async function openPastChat(id: string, title?: string) {
    if (!client) return
    const r = resolvePastChatId(id, sessions)
    const name = title || t('(untitled chat)')
    if ('error' in r) {
      setNotice(r.error === 'ambiguous' ? t('More than one chat starts with {id}; find “{title}” in the list instead.', { id: id.slice(0, 8), title: name }) : t('“{title}” isn’t in your chat list any more.', { title: name }))
      return
    }
    if (detail?.meta.id === r.id) {
      setNotice(t('That’s the chat you’re in.'))
      return
    }
    setOverlay(null)
    try {
      await open(client, r.id)
    } catch (e: any) {
      setError(t('Could not open “{title}”: {error}', { title: name, error: e?.message ?? e }))
    }
  }
  const openPastRef = useRef(openPastChat)
  openPastRef.current = openPastChat
  const pastChatOpen = useCallback((id: string, title?: string) => void openPastRef.current(id, title), [])

  /** sidebar context-menu / palette actions on any session (not just the open one) */
  async function sessionAction(id: string, a: Exclude<SessionAction, 'open' | 'rename' | 'delete'>) {
    if (!client) return
    const title = sessions.find((s) => s.id === id)?.title || t('session')
    try {
      if (a === 'pin' || a === 'unpin') await client.pin(id, a === 'pin')
      else if (a === 'keep-out' || a === 'let-in') {
        // keep this chat out of what other chats can look back at (the chat itself is not changed)
        await setKeptOut(id, a === 'keep-out')
        return
      } else if (a === 'lessons-off' || a === 'lessons-on') {
        await setChatLessons(id, a === 'lessons-on')
        return
      }
      else if (a === 'archive' || a === 'unarchive') {
        await client.archive(id, a === 'archive')
        setNotice(a === 'archive' ? t('Archived “{title}”', { title }) : t('Restored “{title}”', { title }))
      } else if (a === 'fork') {
        const r = await client.fork(id)
        await refreshList(client)
        await open(client, r.session.meta.id)
        setNotice(t('Forked into “{title}”', { title: r.session.meta.title ?? '' }))
        return
      } else if (a === 'copy-md') {
        const x = await client.exportSession(id, 'markdown')
        await navigator.clipboard.writeText(x.content)
        setNotice(exportNotice(t('Copied “{title}” as Markdown', { title }), x.redacted))
      } else {
        const x = await client.exportSession(id, a === 'export-json' ? 'json' : 'markdown')
        const saved = await window.agent.saveFile?.({ name: x.filename, content: x.content, kind: x.format })
        if (saved) setNotice(exportNotice(t('Exported to {path}', { path: saved }), x.redacted))
      }
      await refreshList(client)
    } catch (e: any) {
      const action = a === 'lessons-off' ? t('turn lessons off for this chat') : a === 'lessons-on' ? t('turn lessons on for this chat') : a === 'keep-out' ? t('keep it out of past chats') : a === 'let-in' ? t('let it back into past chats') : t(a.replace('-md', '').replace('-json', '').replace('-', ' '))
      setError(t('Could not {action}: {error}', { action, error: e?.message ?? e }))
    }
  }

  // MCP status, skills and git info for the current folder
  const loadMcp = useCallback(
    async (dir: string) => {
      if (!client) return
      setMcp((m) => (m?.cwd === dir ? m : { cwd: dir }))
      try {
        setMcp({ cwd: dir, data: await client.mcpStatus(dir) })
      } catch (e: any) {
        setMcp({ cwd: dir, error: e.message })
      }
    },
    [client],
  )
  const loadHooks = useCallback(
    async (dir: string) => {
      if (!client) return
      try {
        const data = await client.hooks(dir)
        setHooks({ cwd: dir, data })
      } catch (e: any) {
        setHooks({ cwd: dir, error: e.message })
      }
    },
    [client],
  )
  async function toggleHooks(disabled: boolean) {
    if (!client || !hooks) return
    setHooksBusy(true)
    try {
      setHooks({ cwd: hooks.cwd, data: await client.setHooksDisabled(hooks.cwd, disabled) })
    } catch (e: any) {
      setError(e.message)
    } finally {
      setHooksBusy(false)
    }
  }
  async function restartMcp(name: string) {
    if (!client || !mcp) return
    setRestarting(name)
    try {
      setMcp({ cwd: mcp.cwd, data: await client.restartMcp(mcp.cwd, name) })
    } catch (e: any) {
      setError(e.message)
    } finally {
      setRestarting(undefined)
    }
  }
  const cwd = detail?.meta.cwd
  const home = config?.home
  // code peek — file:line links in tool cards / answers open a read-only viewer in the side panel
  const [peekHist, setPeekHist] = useState<PeekHistory>({ stack: [], at: -1 })
  const peekTarget = peekHist.stack[peekHist.at]
  const [gotoFiles, setGotoFiles] = useState<{ cwd: string; files?: string[]; error?: string }>()
  const openPeek = useCallback((t: PeekTarget) => {
    setPeekHist((h) => pushPeek(h, t))
    setPanel('file')
    try {
      const r: string[] = JSON.parse(localStorage.getItem(PEEK_RECENT) ?? '[]')
      localStorage.setItem(PEEK_RECENT, JSON.stringify([t.path, ...r.filter((x) => x !== t.path)].slice(0, 20)))
    } catch {}
  }, [])
  const peekCtx = useMemo(() => ({ open: openPeek, cwd, sessionId: detail?.meta.id }), [openPeek, cwd, detail?.meta.id])
  // live refresh — the open file reloads as soon as a tool in the running turn edits it
  const peekEdits = useMemo(() => (panel === 'file' ? editKey(state.items, peekTarget?.path, cwd) : ''), [panel, state.items, peekTarget?.path, cwd])
  // another folder: the old file history no longer applies
  const peekCwd = useRef(cwd)
  useEffect(() => {
    if (peekCwd.current === cwd) return
    peekCwd.current = cwd
    setPeekHist({ stack: [], at: -1 })
    setPanel((p) => (p === 'file' ? null : p))
  }, [cwd])
  useEffect(() => {
    ;(window as any).__peekOpen = openPeek
  }, [openPeek])
  // "Search in files" — state lives here so it survives the peek round trip; the tab shows once used
  const [search, setSearch] = useState<SearchState>()
  const openSearch = useCallback((q?: string, opts?: Parameters<typeof handOff>[1]) => {
    setSearch((s) => {
      const base = s ?? emptySearch({ context: searchContextPref() })
      const sel = q ?? window.getSelection()?.toString().trim()
      const query = sel && !sel.includes('\n') ? handOff(sel, opts ?? base.query, base.query) : base.query
      return { ...base, query, sel: query.q === base.query.q ? base.sel : undefined, focus: base.focus + 1 }
    })
    setPanel('search')
  }, [])
  const searchCwd = useRef(cwd)
  useEffect(() => {
    if (searchCwd.current === cwd) return
    searchCwd.current = cwd
    setSearch(undefined)
    setPanel((p) => (p === 'search' ? null : p))
  }, [cwd])
  const openGoTo = useCallback(() => {
    if (!client || !cwd) return
    setOverlay({ kind: 'goToFile' })
    setGotoFiles((g) => (g?.cwd === cwd && g.files ? g : { cwd }))
    client.files(cwd).then(
      (r) => setGotoFiles({ cwd, files: r.files }),
      (e) => setGotoFiles({ cwd, error: e instanceof Error ? e.message : String(e) }),
    )
  }, [client, cwd])
  // the sandbox new commands in this workspace get (composer chip, Settings → Sandbox)
  const [sandbox, setSandbox] = useState<SandboxResponse>()
  const sandboxFor = useRef<string | undefined>(undefined)
  sandboxFor.current = cwd ?? home
  useEffect(() => {
    if (!client) return
    const at = cwd ?? home
    void client.sandbox(at).then((r) => sandboxFor.current === at && setSandbox(r), () => {})
  }, [client, cwd, home])
  const onSandboxChange = useCallback((r: SandboxResponse) => setSandbox(r), [])
  // saved memories this workspace's chats see (composer chip, Settings → Memory); refreshed after each turn (Remember)
  const [memory, setMemory] = useState<MemoryResponse>()
  const memoryFor = useRef<string | undefined>(undefined)
  memoryFor.current = cwd
  useEffect(() => {
    if (!client || state.busy) return
    const at = cwd
    void client.memory(at).then((r) => memoryFor.current === at && setMemory(r), () => {})
  }, [client, cwd, state.busy])
  const onMemoryChange = useCallback((r: MemoryResponse) => setMemory(r), [])
  const reloadMemory = useCallback(() => {
    if (!client) return
    const at = cwd
    void client.memory(at).then((r) => memoryFor.current === at && setMemory(r), () => {})
  }, [client, cwd])
  /** memories changed while the agent works — re-read them so the chat row and the chip are current */
  const memRefreshedKey = useMemo(() => memoryRefreshKey(state.items), [structKey])
  useEffect(() => {
    if (memRefreshedKey) reloadMemory()
  }, [reloadMemory, memRefreshedKey])
  // "Continue when helpers finish" (one user setting; read when helpers show up)
  const [helperAuto, setHelperAutoState] = useState<boolean>()
  const hasHelpers = state.helpers.length > 0
  useEffect(() => {
    if (!client || !hasHelpers) return
    void client.helperSettings().then((r) => setHelperAutoState(r.autoContinue), () => {})
  }, [client, hasHelpers])
  const setHelperAuto = useCallback(
    async (on: boolean) => {
      if (!client) return
      setHelperAutoState(on)
      await client.setHelperAutoContinue(on).then((r) => setHelperAutoState(r.autoContinue), () => setHelperAutoState(!on))
    },
    [client],
  )
  // the experience store (end-of-turn chips, palette, composer badge); refreshed after each turn
  const [experience, setExperience] = useState<ExperienceResponse>()
  // the /refine review card (one per open chat) and whether a compaction may hint at /refine
  const [refineCard, setRefineCard] = useState<RefineCardState>()
  const refineHint = useRef(false)
  // /optimize and /evolve are offered unless they are switched off (or the policy locks them off)
  const [selfImproveOn, setSelfImproveOn] = useState({ optimize: true, evolve: true })
  useEffect(() => {
    if (client && !overlay) void Promise.resolve().then(() => client.selfImprove()).then((r) => setSelfImproveOn({ optimize: r.optimize.enabled, evolve: r.evolve.enabled }), () => {})
  }, [client, overlay])
  const experienceFor = useRef<string | undefined>(undefined)
  experienceFor.current = cwd
  const loadExperience = useCallback(() => {
    if (!client) return Promise.resolve()
    const at = cwd
    return client.experience(at).then((r) => void (experienceFor.current === at && setExperience(r)), () => {})
  }, [client, cwd])
  useEffect(() => {
    if (!state.busy) void loadExperience()
  }, [loadExperience, state.busy])
  useEffect(() => {
    if (client) void client.refineSettings().then((r) => void (refineHint.current = r.autoSuggest), () => {})
  }, [client, state.busy])
  /** the lessons changed while the agent works — re-read them so the chat row's Undo and the chip are current */
  const refreshedKey = useMemo(() => experienceRefreshKey(state.items), [structKey])
  useEffect(() => {
    if (refreshedKey) void loadExperience()
  }, [loadExperience, refreshedKey])
  const chipsKey = useMemo(() => experienceChipsKey(state.items), [structKey])
  useEffect(() => {
    if (chipsKey) void loadExperience()
  }, [loadExperience, chipsKey])
  const onExperienceChange = useCallback((r: ExperienceResponse) => setExperience(r), [])
  const approveExperience = useCallback(
    async (id: string) => {
      if (!client) return
      await client.promoteExperience(id)
      await loadExperience()
      setNotice(t('Lesson approved. Chats follow it from their next step, even mid-task.'))
    },
    [client, loadExperience],
  )
  /** undo a lesson the chat retired automatically (it is used again from the next message) */
  const undoRetiredExperience = useCallback(
    async (id: string) => {
      if (!client) return
      await client.rollbackExperience(id)
      await loadExperience()
      setNotice(t('Lesson back in use from the agent’s next step.'))
    },
    [client, loadExperience],
  )
  /** this chat's memory switch (null = follow the setting); rebuilds the session server-side */
  const setSessionMemory = useCallback(
    async (v: boolean | null) => {
      if (!client || !detail) return
      const id = detail.meta.id
      const d = await client.updateSession(id, { memory: v })
      setDetail((cur) => (cur && cur.meta.id === id ? d : cur))
    },
    [client, detail],
  )
  useEffect(() => {
    if (!client || !cwd) return
    if (mcp?.cwd !== cwd) void loadMcp(cwd)
    if (hooks?.cwd !== cwd) setHooks({ cwd })
    if (plugins?.cwd !== cwd) loadPlugins(cwd)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, cwd])
  // skills follow the session's plugin pick: reload on folder, session or pick change
  const skSid = detail?.meta.id
  const pickKey = JSON.stringify(detail?.meta.plugins ?? null)
  const loadSkills = useCallback(
    (dir: string, id?: string, key?: string) => client?.skills(dir, id).then((list) => setSkills({ cwd: dir, list, sid: id, pick: key }), (e) => setError(e.message)),
    [client],
  )
  useEffect(() => {
    if (!client || !cwd) return
    if (skills?.cwd !== cwd || skills.sid !== skSid || skills.pick !== pickKey) void loadSkills(cwd, skSid, pickKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, cwd, skSid, pickKey])
  // hook runs land in the log during a turn: reload when one ends, when the folder changes, and on new items while the panel is open (a blocked prompt never goes busy)
  useEffect(() => {
    if (client && cwd && !state.busy) void loadHooks(cwd)
  }, [client, cwd, state.busy, panel === 'hooks' ? state.items.length : 0, loadHooks])
  const loadGit = useCallback(
    (dir: string) => client?.gitStatus(dir).then((r) => setGit((g) => (sameGit(g, r.status) ? g : r.status)), () => setGit(null)),
    [client],
  )
  // reload on folder change, when a turn ends, on window focus, and every few seconds while the Git panel is open
  useEffect(() => {
    if (!cwd) return setGit(null)
    if (!client || state.busy) return
    void loadGit(cwd)
  }, [client, cwd, state.busy, loadGit])
  useEffect(() => {
    if (!cwd || !client) return
    const onFocus = () => void loadGit(cwd)
    window.addEventListener('focus', onFocus)
    const t = panel === 'git' ? setInterval(onFocus, 4000) : undefined
    return () => (window.removeEventListener('focus', onFocus), t && clearInterval(t))
  }, [client, cwd, panel, loadGit])
  const chip = branchChip(git)
  const wtChip = detail ? worktreeChip(detail.meta) : null
  /** new task worktrees branch from the main checkout, also when started from inside a task */
  const repoDir = detail?.meta.worktree?.root ?? cwd

  // project profile + repo-derived starters, only while the new-session screen shows
  const startScreen = !!detail && state.items.length === 0
  useEffect(() => {
    const sid = detail?.meta.id
    if (!client || !cwd || !startScreen || workspace?.sid === sid) return
    let live = true
    // refetch per session (git state changes), keeping the last profile of the same folder on screen meanwhile
    setWorkspace((w) => (w?.cwd === cwd ? { ...w, sid } : { cwd, sid }))
    client.workspace(cwd).then(
      (data) => live && setWorkspace({ cwd, sid, data }),
      () => live && setWorkspace((w) => (w?.cwd === cwd && w.data ? w : { cwd, sid, failed: true })),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, cwd, startScreen, detail?.meta.id])

  function pickStarter(st: Starter) {
    if (st.draft) {
      setDraft(st.prompt)
      requestAnimationFrame(() => composer.current?.focus())
    } else void send(st.prompt)
  }

  // rewind / fork / chat reload live in ui/app-rewind.tsx
  const { reloadChat, forkAt, rewindOverlay } = appRewind({ client, detail, cwd, busy: !!state.busy, setOverlay, setError, setDraft, composer, refreshList, loadGit, open, reload: (id: string, items: ChatItem[]) => viewRef.current === id && dispatch({ t: 'history', items }) })

  async function open(c: AgentClient, id: string) {
    const gen = ++openGen.current
    closeStream()
    // claim the view before awaiting so late events from the previous session are dropped
    viewRef.current = id
    switchTarget(id)
    setFind((f) => (f && f.sid === id ? f : undefined))
    const d = await c.getSession(id)
    if (gen !== openGen.current) return
    let messages = d.messages
    // a turn is running: history up to its user message, the server replays the rest
    if (d.busy) {
      const lastUser = messages.map((m) => m.role).lastIndexOf('user')
      if (lastUser >= 0) messages = messages.slice(0, lastUser)
    }
    const compactions = (d.meta.compactions ?? []).filter((c) => c.index <= messages.length)
    // the lesson chips this chat's turns recorded come back where each turn ended
    const h = historyToItems(messages as any, compactions, d.meta.goal, d.meta.pastGoals, (d.meta.lessonsRecorded ?? []).filter((l) => l.index <= messages.length), (d.meta.lessonNotices ?? []).filter((l) => l.index <= messages.length), (d.meta.notRemembered ?? []).filter((l) => l.index < messages.length))
    const dUsage = (d as { usage?: ChatState['usage'] }).usage
    dispatch({ t: 'reset', s: { ...emptyState(), ...(dUsage ? { usage: dUsage } : {}), items: withStepPause(h.items, d.meta.stepPause), todos: h.todos, busy: d.busy, context: d.context, queue: d.queue ?? [], jobs: d.jobs ?? [], helpers: d.helpers ?? [], plan: d.meta.plan, goal: d.meta.goal, pastGoals: d.meta.pastGoals, settings: seedSettings(d, config?.providers ?? []) } })
    setDetail(d)
    setInbox((items) => inboxOpen(items, id))
    const [provider, ...rest] = d.meta.model.split('/')
    setPick({ provider: provider!, model: rest.join('/'), thinking: (d.meta.thinking as ThinkingLevel | undefined) ?? null })
    localStorage.setItem(LAST, id)
    stick.current = true
    // the memory / lessons this view last knew (a session.updated that differs re-reads the switches)
    let learnSeen: { memory?: boolean; experience?: boolean } = { memory: d.memory, experience: d.experience }
    const onEvent = bindSessionStream({
      sessionId: id,
      generation: gen,
      getGeneration: () => openGen.current,
      getViewId: () => viewRef.current,
      onEvent: (e) => {
        dispatch({ t: 'event', e })
        // optional hint (off by default): a compacted chat is a good moment for /refine; it never runs on its own
        if (e.type === 'context.compacted' && refineHint.current) setNotice(t('This chat was compacted. Type /refine to review it for reusable lessons.'))
        // a settings file was edited outside the panel: the Rules view reloads and says what changed; a broken
        // file is worth a notice even with the panel closed (the chat keeps its old rules until it's fixed)
        if (e.type === 'permissions.rules') {
          setRulesEvent({ sid: id, seq: ++rulesSeq.current, e })
          if (e.error && panelRef.current !== 'audit') setNotice(t('{file} has a problem — this chat keeps its previous permission rules', { file: ruleFileLabel(e.error.source, e.error.file) }))
        }
        // goal events too: the sidebar's goal chip follows the rounds
        if (e.type === 'done' || e.type === 'turn.start' || e.type === 'goal.started' || e.type === 'goal.phase' || e.type === 'goal.finished') void refreshList(c)
        // a turn the model connection gave up on offers "Continue" (the marker is written as the turn closes)
        if (e.type === 'done' && e.reason === 'error') setTimeout(() => void c.getSession(id).then((d) => setDetail((x) => (x && x.meta.id === id ? { ...x, interrupted: d.interrupted } : x)), () => {}), 300)
        if (e.type === 'session.updated') {
          // memory / lessons changed somewhere else: re-read this chat's switches so the Memory chip,
          // the chat menu and Settings → Experience follow without reopening the chat
          setDetail((x) => (x ? { ...x, mode: e.mode, learningPending: e.learningPending, meta: { ...x.meta, model: e.model, thinking: e.thinking } } : x))
          if (learnChanged(learnSeen, e)) {
            learnSeen = { memory: e.memory, experience: e.experience }
            void refreshLearning(c, id)
          }
          // the composer's model chip follows a change made elsewhere, not just the thinking level
          const [ep, ...em] = e.model.split('/')
          setPick((p) => (p ? { ...p, ...(ep && em.length ? { provider: ep, model: em.join('/') } : {}), thinking: e.thinking ?? null } : p))
        }
      },
    })
    if (gen !== openGen.current) return
    const batcher = createRafEventBatcher<WireEvent>(onEvent)
    batcherRef.current = batcher
    subRef.current = c.subscribe(id, batcher.push)
    subRef.current.done.catch((e) => {
      if (gen === openGen.current) setError(t('Event stream closed: {error}', { error: e.message }))
    })
  }

  /** take the chat's memory / lessons switches from the server (after a change made elsewhere) */
  async function refreshLearning(c: AgentClient, id: string) {
    const d = await c.getSession(id).catch(() => undefined)
    if (!d) return
    setDetail((x) => (x && x.meta.id === id ? { ...x, ...learningOf(d), meta: { ...x.meta, memory: d.meta.memory, experience: d.meta.experience } } : x))
  }


  function loadPlugins(dir: string) {
    client?.plugins(dir).then((data) => setPlugins({ cwd: dir, data }), () => {})
  }
  const sessionPick: PluginPick = detail?.meta.plugins ?? null
  const pickList = useMemo(() => (plugins && plugins.cwd === cwd ? pickRows(plugins.data, sessionPick) : []), [plugins, cwd, pickKey])
  const pickIsDefault = useMemo(() => {
    if (!cwd) return false
    const saved = defaultPick(localStorage, cwd)
    return saved ? samePick(saved, sessionPick) : sessionPick === null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, pickKey, pickDefaultTick])
  async function setSessionPlugins(next: PluginPick) {
    if (!client || !detail || state.busy) return
    const before = sessionPick
    if (samePick(before, next)) return
    const id = detail.meta.id
    // optimistic: the chip and rows update at once, revert if the server says no
    setDetail((d) => (d && d.meta.id === id ? { ...d, meta: { ...d.meta, plugins: next ?? undefined } } : d))
    setPickSaving(true)
    try {
      const d = await client.updateSession(id, { plugins: next })
      setDetail((cur) => (cur && cur.meta.id === id ? d : cur))
      const msg = pickNotice(pickList, before, next)
      if (msg) setNotice(msg)
    } catch (e: any) {
      setDetail((d) => (d && d.meta.id === id ? { ...d, meta: { ...d.meta, plugins: before ?? undefined } } : d))
      setError(e.message)
    } finally {
      setPickSaving(false)
    }
  }
  function setPickDefault(on: boolean) {
    if (!cwd) return
    saveDefaultPick(localStorage, cwd, on ? sessionPick : null)
    setPickDefaultTick((n) => n + 1)
  }
  const pluginPicker = (variant: 'header' | 'start', compact = false) =>
    detail && pickList.length ? (
      <SessionPlugins
        variant={variant}
        rows={pickList}
        pick={sessionPick}
        busy={state.busy}
        saving={pickSaving}
        compact={compact}
        isDefault={pickIsDefault}
        onChange={(p) => void setSessionPlugins(p)}
        onDefault={setPickDefault}
        onManage={() => setOverlay({ kind: 'extensions', cat: 'plugins' })}
      />
    ) : null

  /** `worktree`:, run the new session in its own git worktree + branch made from `dir` */
  async function newSession(dirIn?: string, worktree?: { name: string }, prefillText?: string) {
    if (!client || !config) return
    const dir = dirIn ?? (await window.agent.pickDirectory?.())
    if (!dir) return
    try {
      const np = newPick.pickFor()
      const keep = np?.thinking && levelsFor(config.providers, np.provider, np.model).includes(np.thinking)
      // the folder's saved plugin pick, minus plugins removed since
      const saved = defaultPick(localStorage, dir)
      let chosen: string[] | undefined
      if (saved) {
        const inst = plugins?.cwd === dir ? plugins.data : await client.plugins(dir).catch(() => undefined)
        chosen = inst ? newSessionPlugins(saved, inst.installed.map((p) => p.name)) : undefined
      }
      const d = await client.createSession({ cwd: dir, provider: np?.provider as any, model: np?.model, mode: detail?.mode, ...(keep ? { thinking: np!.thinking! } : {}), ...(worktree ? { worktree } : {}), ...(chosen ? { plugins: chosen } : {}) })
      if (worktree) setNotice(t('Task “{name}” runs on {branch}; your checkout is untouched', { name: worktree.name, branch: d.meta.worktree?.branch ?? t('its own branch') }))
      await refreshList()
      await open(client, d.meta.id)
      setError(undefined)
      if (prefillText) setDraft(prefillText, d.meta.id)
      else migrateHomeDraft(d.meta.id)
      setTimeout(() => composer.current?.focus(), 50)
    } catch (e: any) {
      setError(e.message)
    }
  }


  async function attach(files: File[]) {
    const { images, docs, unsupported } = partitionComposerFiles(files)
    if (docs.length) {
      const readDocs = await Promise.all(docs.map((d) => readDroppedDocFile(d.file, d.kind, cwd)))
      setAttachedFiles((cur) => [...cur, ...readDocs])
    }
    const rest = [...images, ...unsupported]
    if (!rest.length) return
    const { take, errors } = admitFiles(attachments.length, rest)
    const read = await Promise.all(take.map((x) => readAttachment(rest[x.file]!, ++attachSeq.current).catch((e: Error) => (errors.push(e.message), undefined))))
    const ok = read.filter((a): a is Attachment => !!a)
    if (ok.length) setAttachments((cur) => [...cur, ...ok])
    if (errors.length) setError(errors.join('. '))
  }
  const removeAttachedFile = (id: string) => setAttachedFiles((cur) => cur.filter((f) => f.id !== id))
  function removeAttachment(id: string) {
    setAttachments((cur) => {
      const gone = cur.find((a) => a.id === id)
      if (gone) URL.revokeObjectURL(gone.url)
      return cur.filter((a) => a.id !== id)
    })
  }

  // the card after a crash: Continue sends "continue", Not now closes the open tool calls (a normal message does that too)
  function dropInterrupted(id: string) {
    setDetail((x) => (x && x.meta.id === id && x.interrupted ? { ...x, interrupted: undefined } : x))
  }
  async function dismissInterrupted() {
    if (!client || !detail) return
    const id = detail.meta.id
    dropInterrupted(id)
    await client.dismissInterrupted(id).catch(() => {})
    composer.current?.focus()
  }
  async function send(textIn?: string, deliveryIn?: Delivery) {
    const text = (textIn ?? draft).trim()
    const atts = textIn === undefined ? attachments : []
    const docs = textIn === undefined ? attachedFiles : []
    if ((!text && !atts.length && !docs.length) || !client || !detail) return
    const sid = detail.meta.id
    if (detail.interrupted) dropInterrupted(sid)
    // while the agent works a message is queued for after the turn, or steers it
    const delivery = state.busy ? (deliveryIn ?? 'queue') : undefined
    // images ride along on queued and steering messages too
    // the switch goes with this one message (only when the chat still uses memory)
    const sendOpts = noRememberArmed(noRememberFor, sid) && offerNoRemember(memoryChip(memory, detail)) ? { remember: false } : {}
    const sentNoRemember = () => sendOpts.remember === false && setNoRememberFor((v) => (v === sid ? null : v))
    if (atts.length && !text && !docs.length) {
      setAttachments([], sid)
      stick.current = true
      try {
        await client.send(sid, '', delivery, toWire(atts), sendOpts)
        sentNoRemember()
        atts.forEach((a) => URL.revokeObjectURL(a.url))
      } catch (e: any) {
        setError(e.message)
        setAttachments(atts, sid)
      }
      return
    }
    let prompt = text
    const slash = text.startsWith('/') ? parseSlash(text, slashCommands) : null
    // settings commands wait for the turn to finish; a skill can be queued like any message
    if (slash && delivery && slash.kind !== 'skill') return
    if (slash) {
      const clearSlashDraft = () => textIn === undefined && setDraft('', sid)
      if (slash.kind === 'compact') return clearSlashDraft(), compact(slash.instructions)
      if (slash.kind === 'refine') return clearSlashDraft(), refineChat(slash.note)
      if (slash.kind === 'optimize') return clearSlashDraft(), setOverlay({ kind: 'selfImprove', tab: 'optimize', ...(slash.target ? { target: slash.target } : {}) })
      if (slash.kind === 'evolve') return clearSlashDraft(), setOverlay({ kind: 'selfImprove', tab: 'evolve' })
      if (slash.kind === 'mode') return clearSlashDraft(), setMode(slash.value)
      if (slash.kind === 'model') return clearSlashDraft(), setModel(slash.value)
      if (slash.kind === 'think') return clearSlashDraft(), setThinking(slash.value === 'default' ? null : (slash.value as ThinkingLevel))
      if (slash.kind === 'new') return clearSlashDraft(), newSession(detail.meta.cwd)
      if (slash.kind === 'goal') return clearSlashDraft(), openGoal(slash.objective)
      if (slash.kind === 'preset') return clearSlashDraft(), void import('./lib/presets').then((m) => m.openPresets({ sessionId: sid, cwd: detail.meta.cwd, pick: slash.name || undefined }))
      if (slash.kind === 'unknown-option') return setError(t('Unknown {command} “{arg}”. Type /{command} and pick one.', { command: slash.command, arg: slash.arg }))
      if (slash.kind === 'skill') prompt = skillPrompt(slash.name, slash.rest)
    }
    prompt = composePromptWithFiles(prompt, docs)
    if (textIn === undefined) setDraft('', sid)
    if (atts.length) setAttachments([], sid)
    if (docs.length) setAttachedFiles([], sid)
    stick.current = true
    try {
      await client.send(sid, prompt, delivery, atts.length ? toWire(atts) : undefined, sendOpts)
      sentNoRemember()
      atts.forEach((a) => URL.revokeObjectURL(a.url))
    } catch (e: any) {
      // hard stop at the daily limit refused it; the draft stays so it can be sent after the reset
      setError(e?.code === 'spend_limit' ? t('Not sent: today’s paid spend reached your daily limit and hard stop is on. Raise the limit or turn hard stop off in Usage, or send after midnight.') : e.message)
      if (textIn === undefined) setDraft(text, sid) // back into the chat it was written in, also when another one is open now
      if (atts.length) setAttachments(atts, sid)
      if (docs.length) setAttachedFiles(docs, sid)
    }
  }
  /** review comments go out as a steer while a turn runs (else a new turn); the composer draft is left alone */
  async function sendReview(text: string): Promise<boolean> {
    if (!client || !detail) return false
    stick.current = true
    try {
      await client.send(detail.meta.id, text, state.busy ? 'steer' : undefined)
      return true
    } catch (e: any) {
      setError(e.message)
      return false
    }
  }
  const stop = () => client && detail && client.abort(detail.meta.id)
  /** turn "Don't remember this message" on / off for this chat's next message */
  function toggleNoRemember() {
    if (!detail) return
    const sid = detail.meta.id
    setNoRememberFor((v) => (v === sid ? null : sid))
    requestAnimationFrame(() => composer.current?.focus())
  }
  const queueOp = (f: (c: AgentClient, id: string) => Promise<unknown>) => {
    if (client && detail) f(client, detail.meta.id).catch((e: any) => setError(e.message))
  }
  async function refineChat(note?: string) {
    if (!client || !detail || state.busy) return
    const sid = detail.meta.id
    setRefineCard({ sid, busy: true, ...(note ? { note } : {}) })
    try {
      const result = await client.refine(sid, note ? { note } : {})
      setRefineCard((x) => (x?.sid === sid ? { sid, result } : x))
      void loadExperience()
    } catch (e: any) {
      setRefineCard((x) => (x?.sid === sid ? { sid, error: serverError(e?.message ?? String(e)) } : x))
    }
  }

  async function compact(instructions?: string) {
    if (!client || !detail || state.busy) return
    stick.current = true
    try {
      await client.compact(detail.meta.id, instructions?.trim() ? { instructions: instructions.trim() } : {})
    } catch (e: any) {
      setError(e.message)
    }
  }

  const answer = useCallback(
    async (item: ToolItem, decision: PermissionAnswerBody['decision'], message?: string, scope?: PermissionAnswerBody['scope']) => {
      if (!client || !detail || !item.permission) return false
      try {
        await client.answer(detail.meta.id, item.permission.requestId, { decision, message, ...(scope ? { scope } : {}) })
        return true
      } catch (e: any) {
        // answered already (a double press) — the card closes on its own
        if (isAlreadyAnswered(e)) return true
        setError(e.message)
        return false
      }
    },
    [client, detail],
  )

  const answerQuestion = useCallback(
    async (item: ToolItem, reply: QuestionAnswerBody) => {
      if (!client || !detail || !item.question?.requestId) return
      try {
        await client.answerQuestion(detail.meta.id, item.question.requestId, reply)
      } catch (e: any) {
        if (isAlreadyAnswered(e)) return
        setError(e.message)
      }
    },
    [client, detail],
  )

  /** run the saved plan in an editing mode (the server switches the mode and starts the turn) */
  async function executePlan(mode: PlanExecuteMode) {
    if (!client || !detail) return
    try {
      stick.current = true
      const r = await client.executePlan(detail.meta.id, mode)
      if (r.edited) setNotice(t('Running your edited plan'))
    } catch (e: any) {
      setError(e.message)
    }
  }
  /** start Goal mode (the server switches the mode and drives work → verify → repair) */
  async function startGoal(body: StartGoalBody) {
    if (!client || !detail) return
    stick.current = true
    await client.startGoal(detail.meta.id, body)
    setOverlay(null)
  }
  const openGoal = (objective = '') => setOverlay({ kind: 'goal', draft: state.goal && !objective && !goalRunning(state.goal) ? draftFromGoal(state.goal) : emptyGoalDraft(objective, goalDefaultMode(detail?.mode)) })
  const showGoal = () => document.querySelector('.goal-card:not(.past)')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  const showPlan = () => {
    const id = latestPlanId(state.items)
    document.querySelector(`[data-plan-id="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  async function setMode(mode: string) {
    if (!client || !detail) return
    if (mode === 'fullAccess' && !(await ensureRiskSwitch(client, 'full-access'))) return // the Full access risk switch, confirmed once
    try {
      setDetail(await client.updateSession(detail.meta.id, { mode: mode as any }))
    } catch (e: any) {
      setError(e.message)
    }
  }
  const switchDeps = (providersOverride?: ConfigResponse['providers']) => ({
    pick,
    providers: providersOverride ?? config?.providers ?? [],
    storage: localStorage,
    sessionId: detail?.meta.id,
    updateSession: client ? (id: string, patch: any) => client.updateSession(id, patch) : undefined,
    setPick,
    savePick: newPick.save,
    saveThinking: newPick.setThinking,
    onUpdated: (d: SessionDetail) => (setDetail(d), d.context && dispatch({ t: 'context', context: d.context })),
    onError: setError,
  })
  const setModel = (value: string, providersOverride?: ConfigResponse['providers']) => applyModelSwitch(value, switchDeps(providersOverride))
  const setThinking = (thinking: ThinkingLevel | null) => applyThinkingSwitch(thinking, switchDeps())

  // reserve room for the floating composer so it never covers the transcript
  useLayoutEffect(() => {
    const el = composerWrap.current
    if (!el) return
    const ro = new ResizeObserver(() => mainRef.current?.style.setProperty('--composer-h', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // follow the stream unless the user scrolled up (synchronous on structural turns, RAF-coalesced during token deltas)
  const onTranscriptScroll = useStickyStreamScroll(scroller, stick, state.items, state.busy, structKey)

  // ---- sub-agents ----
  const sid = detail?.meta.id
  const imageSource = useMemo<ToolImageSource | undefined>(
    () =>
      client && sid
        ? { load: cachedLoader(sid, (p) => client.toolImage(sid, p)), vision: detail?.vision, relay: detail?.visionRelay, label: (id: string) => relayLabel(id, config?.providers ?? []) }
        : undefined,
    [client, sid, detail?.vision, detail?.visionRelay, config?.providers],
  )
  // sub-agents (Agents panel) + permission audit state → ui/app-subagents.ts
  const { agentsStored, setAgentSel, agentTx, now, rowsAgents, agentsTab, loadAgents, loadTranscript, openAgent, tx, selRow, childTalk } = useAppSubAgents({ client, sid, panel, setPanel, items: state.items, structKey, busy: state.busy })
  const { auditHere, loadAudit, permViewReq, setPermViewReq } = useAppPermissionAudit({ client, sid, panel, items: state.items, busy: state.busy })
  const planG = useMemo(() => planGraph(state.items), [structKey])
  // the saved plan document (plan mode → PresentPlan)
  const planLatest = useMemo(() => latestPlanId(state.items), [structKey])
  const planWaiting = planPending(state.plan, detail?.mode ?? '')
  const [planCardVisible, setPlanCardVisible] = useState(false)
  const helperMap = useMemo(() => helperIds(state.helpers), [state.helpers])


  // open the plan panel the first time a plan shows up
  const hadTodos = useRef(false)
  useEffect(() => {
    if (state.todos.length && !hadTodos.current) setPanel((p) => p ?? 'plan')
    hadTodos.current = state.todos.length > 0
  }, [state.todos.length])

  const pending = useMemo(() => state.items.find((i): i is ToolItem => i.kind === 'tool' && i.status === 'awaiting'), [structKey])
  const pendingKind = pending ? (pending.question ? 'question' : 'approval') : undefined
  // the agent is blocked on the user: badge the title and, if the window is in the background, notify
  const pendingKey = pending ? (pending.question?.requestId ?? pending.permission?.requestId ?? pending.id) : undefined
  // what waits on you across sessions → bell, dock/taskbar badge, window title ("● (2) Agent")
  const waiting = useMemo(() => waitingList(sessions, inbox), [sessions, inbox])
  const marks = useMemo(() => sessionMarks(inbox), [inbox])
  const badge = bellCount(inbox, badgeCount([], waiting, detail?.meta.id), waitingNow, detail?.meta.id)
  useEffect(() => {
    document.title = badgeTitle(document.title, badge, !!pendingKey)
    void window.agent?.notify?.badge(badge)
  }, [badge, pendingKey])
  openRef.current = (id) => {
    setInboxTab(null)
    if (client) void open(client, id).catch((e) => setError(String(e?.message ?? e)))
  }
  const testNotice = () => {
    const sample = pending ? attentionText(pending) : undefined
    showSystemNotice(
      { sessionId: detail?.meta.id ?? '', kind: 'done', title: sample ? t('{title} — test', { title: sample.title }) : t('Notifications are on'), body: sample?.body ?? t('This is how a finished run or an approval request will look.') },
      notify.sound,
      () => {},
    )
    if (notify.sound) playChime('done', notify.volume)
    setNotice(t('Test notification sent — if nothing appeared, allow notifications for this app in your system settings'))
  }
  const usedSkills = useMemo(
    () => new Set(state.items.flatMap((i) => (i.kind === 'tool' && i.name === 'Skill' && i.status !== 'error' && (i.input as any)?.name ? [String((i.input as any).name)] : []))),
    [structKey],
  )
  const rows = useCachedGroupRows(state.items, structKey)
  // earlier edits of a batched step ↔ the check on its last edit
  const stepLinks = useMemo(() => stepDiagLinks(state.items, cwd), [structKey, cwd])
  const stepEdits = useCallback((id: string) => editsByFile(stepLinks, id), [stepLinks])
  const last = state.items[state.items.length - 1]
  const streamingNow = last && ((last.kind === 'assistant' && last.streaming) || (last.kind === 'reasoning' && last.streaming) || (last.kind === 'tool' && last.status === 'running'))
  const modelValue = pick ? `${pick.provider}|${pick.model}` : undefined
  const thinkLevels = levelsFor(config?.providers ?? [], pick?.provider, pick?.model)
  const mode = detail?.mode ?? 'default'
  const slashCommands = useMemo<SlashCommand[]>(
    () => localizeCommands([
      ...builtinCommands({
        modes: !state.busy ? (config?.modes ?? []).map((m) => ({ value: m, label: MODE_LABEL[m] ?? m, description: MODE_HINT[m] })) : [],
        models: slashModelOptions(config?.providers ?? [], state.busy),
        thinking: thinkLevels.length && !state.busy
          ? [{ value: 'default', label: t('Default'), description: t('Let the provider decide') }, ...thinkLevels.map((l) => ({ value: l, label: t(THINKING_INFO[l].label), description: t(THINKING_INFO[l].description) }))]
          : [],
        canCompact: !!detail && !state.busy,
        canRefine: !!detail && !state.busy,
        canOptimize: selfImproveOn.optimize,
        canEvolve: selfImproveOn.evolve,
        canNew: !!detail,
        canGoal: !!detail && !state.busy && detail.mode !== 'plan',
      }),
      ...(skills?.list ?? []).map((sk) => ({ name: sk.name, description: sk.description, kind: 'skill' as const, args: '<task>' })),
    ], lang.locale),
    [config, detail, state.busy, skills, thinkLevels.join(), lang.locale, selfImproveOn],
  )
  const loadFiles = useCallback(
    async (): Promise<PathEntry[]> => {
      if (!client || !cwd) return []
      const r = await client.files(cwd)
      return [...r.dirs.map((path) => ({ path, dir: true })), ...r.files.map((path) => ({ path, dir: false }))]
    },
    [client, cwd],
  )
  const done = state.todos.filter((t) => t.status === 'completed').length
  const mcpUp = mcp?.data?.servers.filter((s) => s.status === 'connected').length ?? 0
  const mcpBad = mcp?.data?.servers.some((s) => s.status === 'failed')
  const hb = hooksBadge(hooks?.cwd === cwd ? hooks?.data : undefined)
  const ab = auditBadge(auditHere?.data)

  // header: side-panel tabs + how much chrome fits next to the session title
  const topbarRef = useRef<HTMLElement>(null)
  const topbarW = useContentWidth(topbarRef)
  const modeLayout = useModeLayout({
    inChat: !!detail,
    panel,
    setPanel,
    hasGit: !!git,
  })
  const panelTabs: PanelTab[] = [
    { id: 'plan', icon: <ListChecks size={14} />, label: t('Plan'), count: state.todos.length ? `${done}/${state.todos.length}` : '' },
    ...(detail ? [{ id: 'side', icon: <MessageCircleQuestionMark size={14} />, label: t('Side chat'), count: sideCount(sideThreads[detail.meta.id]) ? String(sideCount(sideThreads[detail.meta.id])) : '', live: (sideThreads[detail.meta.id] ?? []).some((m) => m.status === 'streaming') }] : []),
    { id: 'agents', icon: <Network size={14} />, label: t('Agents'), count: agentsTab.n, live: agentsTab.live, alert: agentsTab.live },
    { id: 'mcp', icon: <Plug size={14} />, label: 'MCP', count: mcp?.data?.servers.length ? `${mcpUp}/${mcp.data.servers.length}` : '', warn: !!mcpBad, alert: !!mcpBad },
    { id: 'skills', icon: <Sparkles size={14} />, label: t('Skills'), count: skills?.list.length ? String(skills.list.length) : '' },
    { id: 'hooks', icon: <Webhook size={14} />, label: t('Hooks'), count: hb.n, warn: !!hb.warn, alert: !!hb.warn },
    { id: 'audit', icon: <ShieldCheck size={14} />, label: t('Permissions'), count: ab.n, warn: ab.warn },
    ...(git ? [{ id: 'git', icon: <GitBranch size={14} />, label: 'Git', count: chip?.dirty ? String(chip.dirty) : '', warn: !!git.conflicted.length, alert: !!git.conflicted.length }] : []),
    ...(search && cwd ? [{ id: 'search', icon: <TextSearch size={14} />, label: t('Search'), count: '' }] : []),
    ...(peekTarget ? [{ id: 'file', icon: <FileCode2 size={14} />, label: baseName(peekTarget.path) || 'File', count: '' }] : []),
  ].map((t) => ({ ...t, active: panel === t.id }))
  const pickChipInfo = detail && pickList.length ? pickChip(pickList, sessionPick) : null
  // the plugins chip takes its share of the header first (icon + label + padding + gap)
  const pickChipW = pickChipInfo ? 12 + 6 + 22 + 8 + textW(pickChipInfo.label, 6.6) : 0
  const topPlan = planTopbar({
    // before the first measure, plan for a roomy header (the observer corrects it before paint)
    width: (topbarW || 2000) - pickChipW,
    tabs: panelTabs,
    mode: detail ? (MODE_LABEL[mode] ?? mode) : '',
    project: cwd ? projectName(repoDir ?? cwd) : '',
    branch: chip ? (wtChip ? wtChip.label : chip.label) : '',
  })

  // find-bar effects + global shortcuts (extracted)
  const { openFind, openHit } = useAppFindShortcuts({
    client,
    setNotice, setDraft,
    open,
    query,
    setFind,
    find,
    setError,
    threadRef,
    stick,
    scroller,
    detail,
    overlay,
    setOverlay,
    openGoTo,
    openSearch,
    newHere,
    newSession,
    setPanel,
    toggleSidebar,
    theme,
    composer,
    setRenaming,
    state,
    pending,
    stop,
    startScreen,
    workspace,
    cwd,
    draft,
    pickStarter,
  })

  // command palette entries
  const reviews = useMemo(() => (detail ? reviewPoints(state.items, state.busy) : new Map<string, { index: number; files: number }>()), [detail, structKey, state.busy])
  const forks = useMemo(() => (detail ? forkPoints(state.items, state.busy) : new Map<string, number | null>()), [detail, structKey, state.busy])
  const stepRewindKey = useMemo(() => stepRewindRefreshKey(state.items), [structKey])
  const origin = useMemo(() => (detail ? forkOrigin(detail.meta, sessions) : undefined), [detail, sessions])
  const lastUserIndex = useMemo(() => {
    for (let i = state.items.length - 1; i >= 0; i--) {
      const it = state.items[i]!
      if (it.kind === 'user' && it.index !== undefined) return it.index
    }
    return undefined
  }, [structKey])
  const commands = useMemo<Command[]>(
    () =>
      buildAppCommands({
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
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [side.rail, side.why, sidePref, winW, panel, cwd, state.busy, config, detail, sessions, skills, mcp, client, theme.pref, thinkLevels.join(), lastUserIndex, chip?.label, chip?.dirty, notify, badge, state.goal, sandbox, memory, setSessionMemory, noRememberFor, experience, loadExperience, reply, lang.locale, lang.pref, diag?.crashReports, modeLayout.commands],
  )

  const onAnswer = (t: ToolItem) => (d: Decision, m?: string, scope?: PermissionAnswerBody['scope']) => answer(t, d, m, scope)

  const { renderItem, renderRows, withStepRewind, rowDepCtx } = buildChatRenderers({
    cwd,
    detail,
    state,
    setOverlay,
    forkAt,
    setDraft,
    composer,
    reviews,
    forks,
    client,
    repoDir,
    diffMode,
    setDiffMode,
    onAnswer,
    setPanel,
    newSession,
    setNotice,
    openAgent,
    openGoal,
    helperMap,
    planLatest,
    executePlan,
    setPlanCardVisible,
    answerQuestion,
    config,
    experience,
    approveExperience,
    undoRetiredExperience,
    memory,
    reloadMemory,
    setSessionMemory,
    chatLessonsRef,
    stepLinks,
    stepRewindKey,
    onRegenerate: (replyId: string) => {
      const turn = precedingUserTurn(state.items, replyId)
      if (turn) void rewindAndResend(turn.index, turn.text, { client, sessionId: detail?.meta.id, busy: !!state.busy, reloadChat, send: (txt) => send(txt), onError: setError })
    },
    onEditUser: (index: number, nextText: string) => rewindAndResend(index, nextText, { client, sessionId: detail?.meta.id, busy: !!state.busy, reloadChat, send: (txt) => send(txt), onError: setError }),
    loadGit,
    reloadChat,
    send,
  })


  const ThemeIcon = theme.pref === 'system' ? Monitor : theme.pref === 'dark' ? Moon : Sun

  return (
    <ToolImageContext.Provider value={imageSource}>
    <PeekCtx.Provider value={peekCtx}>
    <PastChatOpenContext.Provider value={client ? pastChatOpen : undefined}>
    <div className={`app mode-coding ${modeLayout.className} ${panel ? 'with-panel' : ''} ${panel === 'agents' && selRow ? 'panel-wide' : ''} ${panel === 'git' ? 'panel-git' : ''} ${panel === 'file' ? 'panel-file' : ''} ${resize.resizing ? 'resizing' : ''} ${side.rail ? 'sidebar-rail' : ''} ${side.rail && peek ? 'sidebar-peek' : ''}`} style={resize.style}>
      <Sidebar
        marks={marks}
        sessions={sessions}
        hits={hits}
        query={query}
        setQuery={setQuery}
        activeId={detail?.meta.id}
        onOpen={(id) => (setPeek(false), client && open(client, id))}
        onOpenHit={(h) => (setPeek(false), void openHit(h))}
        rail={side.rail}
        railWhy={side.why}
        peek={side.rail && peek}
        searchFocus={searchFocus}
        onExpand={(search) => toggleSidebar(search)}
        onCollapse={() => toggleSidebar()}
        onPin={() => setSidePref('open')}
        onClosePeek={() => setPeek(false)}
        onNew={() => void newHere()}
        onHome={goHome}
        onOpenFolder={() => newSession()}
        onDelete={removeSession}
        onAction={(id, a) => void sessionAction(id, a)}
        pastChats={!!(memory?.enabled && memory.pastChats)}
        learning={memory && experience ? { memory: memory.enabled, lessons: experience.enabled } : undefined}
        onRename={(id, t) => void renameSession(id, t)}
        renaming={renaming}
        setRenaming={setRenaming}
        canNew={!!cwd}
        disabled={!client}
        footActions={[
          // rank 0 folds into "More" last; theme and language always stay
          { id: 'theme', keep: true, rank: -1, icon: <ThemeIcon size={15} />, label: t('Change theme'), title: `${t('Theme: {name}', { name: t(theme.pref === 'system' ? 'match system' : theme.pref) })} (${modKey()}⇧L)`, onClick: () => theme.cycle() },
          { id: 'keys', rank: 5, icon: <Keyboard size={15} />, label: t('Keyboard shortcuts'), title: t('Keyboard shortcuts (?)'), onClick: () => setOverlay({ kind: 'keys' }) },
          { id: 'memory', keep: true, rank: -2, icon: <Brain size={15} />, label: t('Memory & instructions'), title: memoryChip(memory, detail)?.title ?? t('Memory & instructions'), on: !!readyCount(experience), className: 'side-memory', testid: 'side-memory', onClick: () => setOverlay({ kind: 'memory', ...(readyCount(experience) ? { tab: 'experience' as const } : {}) }) },
          { id: 'connections', rank: 0, icon: <Plug size={15} />, label: t('Connections'), onClick: () => setOverlay({ kind: 'connections' }) },
          { id: 'extensions', rank: 1, icon: <Blocks size={15} />, label: t('Extensions'), onClick: () => setOverlay({ kind: 'extensions' }) },
          { id: 'security', keep: true, rank: 4, icon: <ShieldCheck size={15} />, label: t('Security & privacy'), className: 'side-security', testid: 'side-security', onClick: () => setOverlay({ kind: 'security' }) },
        ]}
        footer={
          <>
            <Menu
              label={t('Language')}
              placement="top"
              width={250}
              items={languageMenuItems({ pref: lang.pref, system: lang.system, locale: lang.locale, reply })}
              onSelect={(id) => {
                const a = parseLangMenuId(id)
                if (a && 'ui' in a) lang.set(a.ui)
                else if (a) pickReply(a.reply)
              }}
              trigger={({ toggle, ref, ...a }) => (
                <button ref={ref} {...a} className="icon-btn side-lang" onClick={toggle} title={`${t('Language')}: ${LOCALE_NAME[lang.locale]} · ${t('Agent replies')}: ${replySummary(reply, lang.locale)}`} aria-label={t('Language')}>
                  <Languages size={15} />
                </button>
              )}
            />
            <span className="grow" />
            <button className="side-version" onClick={() => setOverlay({ kind: 'about' })} title={t('About Open Ode Agent')}>
              v{config?.version ?? ''}
            </button>
          </>
        }
      />

      <main className="main" ref={mainRef}>
        <header className={`topbar ${topPlan.kbarCompact ? 'kbar-compact' : ''}`} ref={topbarRef}>
          <div className="crumbs">
            {cwd ? (
              <>
                <span className={`crumb-project ${topPlan.projectCompact ? 'project-compact' : ''}`} title={repoDir && repoDir !== cwd ? t('{repo} · this task runs in {cwd}', { repo: repoDir, cwd }) : cwd}>
                  {projectName(repoDir ?? cwd)}
                </span>
                {chip && (
                  <button className={`chip branch ${wtChip ? 'worktree' : ''} ${chip.warn ? 'warn' : ''} ${panel === 'git' ? 'on' : ''} ${topPlan.branchCompact ? 'compact' : ''}`} aria-label={t(wtChip ? 'Worktree {label}' : 'Branch {label}', { label: wtChip ? wtChip.label : chip.label })} title={`${wtChip ? wtChip.title + '\n' : ''}${chip.title} · ${t('click for the Git panel')}`} onClick={() => setPanel(panel === 'git' ? null : 'git')}>
                    {wtChip ? <FolderGit2 size={12} /> : <GitBranch size={12} />} <span className="branch-name">{wtChip ? wtChip.label : chip.label}</span>
                    {chip.ahead > 0 && (
                      <span className="ab ahead" aria-label={t('{n} ahead', { n: chip.ahead })}>
                        ↑{chip.ahead}
                      </span>
                    )}
                    {chip.behind > 0 && (
                      <span className="ab behind" aria-label={t('{n} behind', { n: chip.behind })}>
                        ↓{chip.behind}
                      </span>
                    )}
                    {chip.dirty > 0 && <span className="dirty">±{chip.dirty}</span>}
                  </button>
                )}
                <span className="crumb-sep">/</span>
                {(() => {
                  const cur = sessions.find((s) => s.id === detail?.meta.id)
                  const title = cur?.title || t('New session')
                  return (
                    <span
                      className="crumb-title"
                      data-testid="crumb-title"
                      onDoubleClick={() => detail && setRenaming(detail.meta.id)}
                      // the full title on hover (it is cut short in a narrow header)
                      title={crumbTitleTip(title, !!detail)}
                    >
                      {cur?.pinnedAt && <Pin size={11} className="crumb-pin" aria-label={t('Pinned')} />}
                      {title}
                    </span>
                  )
                })()}
              </>
            ) : (
              <span className="crumb-title faint">{t('No folder open')}</span>
            )}
          </div>
          <span className="grow" />
          {pluginPicker('header', true) /* ui-simple: the mode chip is in the composer only */}
          {detail && <TimelineButton onClick={() => setOverlay({ kind: 'timeline' })} />}
          <PanelTabs tabs={panelTabs} plan={topPlan} panel={panel} onPanel={(id) => setPanel(id as PanelId | null)} />
          <BellButton count={badge} waiting={waiting.some((w) => w.sessionId !== detail?.meta.id)} muted={!notify.enabled} open={!!inboxTab} onClick={() => setInboxTab(inboxTab ? null : 'activity')} />
          <button className="kbar" onClick={() => setOverlay({ kind: 'palette' })} aria-label={t('Command palette')} title={`${t('Command palette')} (${modKey()}K)`}>
            <CommandIcon size={13} />
            <Kbd>{`${modKey()}K`}</Kbd>
          </button>
        </header>
        {inboxTab && (
          <Inbox
            tab={inboxTab}
            onTab={setInboxTab}
            items={inbox}
            waiting={waiting}
            now={waitingNow}
            viewing={detail?.meta.id}
            settings={notify}
            onSettings={setNotify}
            onOpen={(id) => openRef.current(id)}
            onReadAll={() => setInbox(inboxReadAll)}
            onClear={() => setInbox(inboxClear)}
            onTest={testNotice}
            onClose={closeInbox}
            project={projectName}
            onRemove={(ids) => {
              const gone = new Set(ids)
              setInbox((items) => items.filter((i) => !gone.has(i.id)))
            }}
          />
        )}
        {notice && !error && (
          <div className="toast ok" role="status">
            <CircleCheck size={16} />
            <span className="grow ellipsis">{notice}</span>
            <button className="icon-btn xs" onClick={() => setNotice(undefined)} aria-label={t('Dismiss')}>
              <X size={13} />
            </button>
          </div>
        )}
        {error && (
          <div className="toast" role="alert">
            <CircleAlert size={16} />
            <span className="grow">{serverError(error)}</span>
            <button className="icon-btn xs" onClick={() => setError(undefined)} aria-label={t('Dismiss')}>
              <X size={13} />
            </button>
          </div>
        )}
        {refineCard && detail && refineCard.sid === detail.meta.id && (
          <RefineCard s={refineCard} minRuns={experience?.minRuns ?? 2} onClose={() => setRefineCard(undefined)} onOpen={() => (setRefineCard(undefined), setOverlay({ kind: 'memory', tab: 'experience' as const }))} />
        )}
        <SessionsSetAsideNote note={config?.sessionsSetAside} home={config?.home} />
        <div className="stage">
          {find && detail && find.sid === detail.meta.id && (
            <FindBar
              q={find.q}
              setQ={(q) => setFind((f) => (f ? { ...f, q, index: undefined } : f))}
              cur={find.cur}
              total={find.matches?.length ?? 0}
              role={find.matches?.[find.cur]?.role}
              loading={find.loading && !find.matches}
              focusKey={find.focus}
              onStep={(dir) => setFind((f) => (f ? { ...f, cur: stepMatch(f.cur, f.matches?.length ?? 0, dir) } : f))}
              onClose={() => setFind(undefined)}
            />
          )}
          <section
            className="transcript"
            ref={scroller}
            onScroll={onTranscriptScroll}
          >
            <div className="thread" ref={threadRef}>
              {origin && <ForkBanner origin={origin} onOpen={(id) => client && void open(client, id)} />}
              {!detail && <Welcome sessions={sessions} home={home} config={config} onOpenFolder={() => newSession()} onOpenProject={(d) => newSession(d)} />}
              {detail && state.items.length === 0 && (
                <SessionStart
                  cwd={detail.meta.cwd}
                  home={home}
                  config={config}
                  workspace={workspace}
                  sessions={sessions}
                  onPick={pickStarter}
                  onOpenProject={(d) => newSession(d)}
                  onOpenFolder={() => newSession()}
                  modeChip={
                    <button className={`chip mode ${mode}`} onClick={() => setOverlay({ kind: 'palette', q: 'Mode: ' })} title={`${MODE_HINT[mode]} · ${t('Change')}`}>
                      {MODE_ICON[mode]} {MODE_LABEL[mode]}
                    </button>
                  }
                  pluginsChip={pluginPicker('start')}
                  modelChip={
                    pick && (
                      <button className="chip model" onClick={() => setOverlay({ kind: 'palette', q: 'Model: ' })} title={t('Change model')}>
                        <span className="mono">{pick.model}</span>
                        {effectiveLevel(thinkLevels, pick.thinking) && <span className="think-tag">{t(THINKING_INFO[effectiveLevel(thinkLevels, pick.thinking)!].label)}</span>}
                      </button>
                    )
                  }
                />
              )}
              <StepEditsCtx.Provider value={stepEdits}>{withStepRewind(<ThreadRowList rows={rows} links={stepLinks} depCtx={rowDepCtx} renderItem={renderItem} onOpenPlan={() => setPanel('plan')} />)}</StepEditsCtx.Provider>
              {state.busy && !pending && !streamingNow && (
                <div className="working">
                  <span className="dots" aria-hidden>
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="shimmer">{t('Working')}</span>
                </div>
              )}
            </div>
          </section>
          <div className="composer-dock" ref={composerWrap}>
            {goalRunning(state.goal) && <GoalStrip goal={state.goal!} onShow={showGoal} />}
            {detail && showInterrupted(detail.interrupted, state.busy) && <InterruptedBar info={detail.interrupted} onContinue={() => void send(continueText())} onDismiss={() => void dismissInterrupted()} />}
            {planWaiting && !planCardVisible && <PlanReadyBar plan={state.plan!} busy={state.busy} onExecute={(m) => void executePlan(m)} onShow={showPlan} />}
            <Composer
              ref={composer}
              draft={draft}
              setDraft={setShownDraft}
              onSend={(t) => send(t)}
              commands={slashCommands}
              loadFiles={cwd ? loadFiles : undefined}
              onStop={stop}
              onDeliver={(d) => send(undefined, d)}
              attachments={attachments}
              attachedFiles={attachedFiles}
              onAttach={(f) => void attach(f)}
              onRemoveAttachment={removeAttachment}
              onRemoveFile={removeAttachedFile}
              vision={detail?.vision}
              visionRelay={detail?.visionRelay}
              relayName={(id) => relayLabel(id, config?.providers ?? [])}
              queue={
                <QueuePanel
                  items={state.queue}
                  busy={state.busy}
                  onEdit={(qid, text) => queueOp((c, id) => c.updateQueued(id, qid, { text }))}
                  onRemoveImage={(qid, path) => queueOp((c, id) => c.updateQueued(id, qid, { removeImages: [path] }))}
                  onRemove={(qid) => queueOp((c, id) => c.removeQueued(id, qid))}
                  onKind={(qid, kind) => queueOp((c, id) => c.updateQueued(id, qid, { kind }))}
                  onSendNow={(qid) => ((stick.current = true), queueOp((c, id) => c.sendQueued(id, qid)))}
                />
              }
              busy={state.busy}
              disabled={!detail}
              pending={pendingKind}
              escalation={!!pending && isEscalation(pending)}
              sandbox={sandboxChip(sandbox)}
              onSandbox={client ? () => setOverlay({ kind: 'sandbox' }) : undefined}
              noRemember={detail && offerNoRemember(memoryChip(memory, detail)) ? { armed: noRememberArmed(noRememberFor, detail.meta.id), onToggle: () => toggleNoRemember() } : undefined}
              memory={withChatLessons(withLessons(memoryChip(memory, detail), experience), detail && experience ? chatLessons(detail, experience.enabled, memory?.enabled) : undefined)}
              onMemory={client ? () => setOverlay({ kind: 'memory', ...(readyCount(experience) ? { tab: 'experience' as const } : {}) }) : undefined}
              mode={detail?.mode}
              modes={config?.modes ?? []}
              setMode={setMode}
              model={modelValue}
              providers={config?.providers ?? []}
              setModel={setModel}
              onEnsureModels={() => ensureModelsUnlocked()}
              thinking={pick?.thinking}
              thinkingLevels={thinkLevels}
              setThinking={setThinking}
              usage={state.usage}
              context={state.context ?? detail?.context}
              onCompact={detail ? () => compact() : undefined}
              onUsage={() => setOverlay({ kind: 'usage' })}
              onOpenFolder={() => newSession()}
              onNewHere={cwd ? () => newSession(cwd) : undefined}
              onSkills={() => setOverlay({ kind: 'palette', q: '' })}
              onSaveAsSkill={() => {
                const src = chatSourceForSkill({ selection: window.getSelection()?.toString(), items: state.items })
                if (!src) return void setNotice(t('Select chat text or wait for a reply, then try again.'))
                if (!cwd || !client) return void setNotice(t('Open a folder first'))
                setSaveAsSkill({ text: src })
              }}
              layout={modeLayout.layout}
            />
            {(cwd || state.jobs.length > 0 || state.helpers.length > 0) && (
              <div className="dock-meta">
                <HelpersChip
                  helpers={state.helpers}
                  items={state.items}
                  onStop={(hid) => (client && detail ? client.stopHelper(detail.meta.id, hid) : Promise.resolve())}
                  onSteer={(hid, text) => (client && detail ? client.steerHelper(detail.meta.id, hid, text) : Promise.reject(new Error(t('No session'))))}
                  onAnswer={(it, d) => answer(it, d)}
                  onOpen={openAgent}
                  autoContinue={helperAuto}
                  onAutoContinue={(on) => void setHelperAuto(on)}
                />
                <JobsChip jobs={state.jobs} onPreview={(u) => void window.open(u, "_blank", "noopener")} onKill={(jid) => (client && detail ? client.killJob(detail.meta.id, jid) : Promise.resolve())} />
                {cwd && (
                  <span className="mono dock-project" title={cwd}>
                    {projectLine(short(cwd, home), chip).map((part, i) => (
                      <span key={i}>{part}</span>
                    ))}
                    <CodeMapStatus client={client} cwd={cwd} onOpen={() => setOverlay({ kind: 'codeIndex' })} />
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      <aside className={`side-panel ${panel ? 'open' : ''}`} aria-hidden={!panel}>
        {resize.handle}
        <div className="side-panel-inner">
          <div className="sp-head">
            <span className="sp-title">{t(panel === 'plan' ? 'Plan' : panel === 'side' ? 'Side chat' : panel === 'agents' ? (selRow ? 'Sub-agent transcript' : 'Sub-agents') : panel === 'mcp' ? 'MCP servers' : panel === 'hooks' ? 'Hooks' : panel === 'audit' ? 'Permissions' : panel === 'git' ? 'Source control' : panel === 'file' ? 'Code peek' : panel === 'search' ? 'Search in files' : 'Skills')}</span>
            <span className="grow" />
            <button className="icon-btn sm" onClick={() => setPanel(null)} aria-label={t('Close panel')} title={t('Close panel')}>
              <X size={14} />
            </button>
          </div>
          <div className={`sp-body ${panel === 'file' || panel === 'search' || panel === 'side' ? 'flush' : ''}`}>
            {panel === 'side' &&
              (detail ? (
                <SideChatPanel
                  key={detail.meta.id}
                  msgs={sideThreads[detail.meta.id] ?? []}
                  agentBusy={state.busy}
                  disabled={client ? undefined : t('Not connected')}
                  onAsk={(q) => void askSide(detail.meta.id, q)}
                  onStop={() => sideAborts.current.get(detail.meta.id)?.abort()}
                  onClear={() => setSideThreads((all) => ({ ...all, [detail.meta.id]: [] }))}
                  onAskAgent={(q) => prefill(draft.trim() ? `${draft.trimEnd()}\n\n${q}` : q)}
                  onUseAnswer={(a) => prefill(sideToComposer(a, draft))}
                />
              ) : (
                <div className="panel-empty">{t('Open a chat to ask side questions about it.')}</div>
              ))}
            {panel === 'file' &&
              (client && cwd && peekTarget ? (
                <FilePeekPanel
                  client={client}
                  cwd={cwd}
                  target={peekTarget}
                  canBack={peekHist.at > 0}
                  canForward={peekHist.at < peekHist.stack.length - 1}
                  onBack={() => setPeekHist((h) => ({ ...h, at: Math.max(0, h.at - 1) }))}
                  onForward={() => setPeekHist((h) => ({ ...h, at: Math.min(h.stack.length - 1, h.at + 1) }))}
                  onTarget={(t) => setPeekHist((h) => ({ ...h, stack: h.stack.map((x, i) => (i === h.at ? t : x)) }))}
                  onGoTo={openGoTo}
                  refreshKey={`${state.busy}|${peekEdits}`}
                  onSearchAll={(q, opts) => openSearch(q, opts)}
                  onFrom={(f) => (f.kind === 'search' ? setPanel('search') : f.kind === 'git' ? setPanel('git') : detail && setOverlay({ kind: 'review', scope: f.scope, ...(f.index !== undefined ? { index: f.index } : {}), ...(f.path ? { path: f.path } : {}) }))}
                />
              ) : (
                <div className="panel-empty">{t('Click a file:line in a tool card or an answer to read it here.')}{cwd ? ' ' + t('Or press {key} to go to a file.', { key: `${modKey()}+P` }) : ''}</div>
              ))}
            {panel === 'search' &&
              (client && cwd ? (
                <SearchPanel client={client} cwd={cwd} state={search ?? emptySearch({ context: searchContextPref() })} onState={setSearch} onOpen={openPeek} />
              ) : (
                <div className="panel-empty">{t('Open a folder first')}</div>
              ))}
            {panel === 'plan' && <PlanPanel todos={state.todos} />}
            {panel === 'agents' &&
              (!detail ? (
                <div className="panel-empty">{t('Open a folder first')}</div>
              ) : selRow ? (
                <AgentTranscript
                  key={selRow.id}
                  row={selRow}
                  now={now}
                  brief={tx?.brief}
                  items={tx?.items}
                  loading={agentTx?.loading}
                  error={agentTx?.id === selRow.id ? agentTx.error : undefined}
                  awaiting={awaitingChildren(state.items, selRow.id)}
                  renderItems={renderRows}
                  onBack={() => setAgentSel(null)}
                  onRefresh={() => loadTranscript(selRow.id)} talk={childTalk}
                />
              ) : (
                <AgentsPanel helperOf={helperMap.byAgent} rows={rowsAgents} plan={planG} now={now} onOpen={setAgentSel} onRefresh={() => sid && loadAgents(sid)} loading={agentsStored?.loading} onModels={() => setOverlay({ kind: 'roleModels' })} />
              ))}
            {panel === 'mcp' && (detail ? <McpPanel data={mcp?.data} error={mcp?.error} onRefresh={() => cwd && loadMcp(cwd)} onRestart={restartMcp} busy={restarting} /> : <div className="panel-empty">{t('Open a folder first')}</div>)}
            {panel === 'hooks' && (detail ? <HooksPanel data={hooks?.data} error={hooks?.error} home={home} busy={hooksBusy} onRefresh={() => cwd && loadHooks(cwd)} onToggle={toggleHooks} /> : <div className="panel-empty">{t('Open a folder first')}</div>)}
            {panel === 'audit' && (detail && sid ? <PermissionsPanel key={sid} client={client} viewRequest={permViewReq} sid={sid} busy={state.busy} rulesEvent={rulesEvent?.sid === sid ? rulesEvent : undefined} data={auditHere?.data} error={auditHere?.error} loading={auditHere?.loading} cwd={cwd} onRefresh={() => sid && loadAudit(sid)} onOpenChat={(id) => client && void open(client, id)} /> : <div className="panel-empty">{t('Open a folder first')}</div>)}
            {panel === 'git' &&
              (client && cwd ? (
                <GitPanel client={client} cwd={cwd} sessionId={detail?.meta.id} status={git} onStatus={setGit} onError={setError} onNotice={setNotice} focusKey={gitFocus} draftKey={gitDraftKey} onReview={detail ? () => setOverlay({ kind: 'review', scope: 'tree' }) : undefined}
                  worktrees={{
                    sessions,
                    currentId: detail?.meta.worktree?.id,
                    newKey: wtNewKey,
                    onNewTask: (name) => newSession(repoDir, { name }),
                    onOpenSession: (id) => client && void open(client, id),
                    onNewSessionIn: (dir) => newSession(dir),
                  }}
                />
              ) : (
                <div className="panel-empty">{t('Open a folder first')}</div>
              ))}
            {panel === 'skills' && (detail ? <SkillsPanel skills={skills?.list} used={usedSkills} home={home} onManage={() => setOverlay({ kind: 'extensions', cat: 'skills' })} /> : <div className="panel-empty">{t('Open a folder first')}</div>)}
          </div>
        </div>
      </aside>

      {overlay?.kind === 'goToFile' && (
        <GoToFile
          files={gotoFiles?.cwd === cwd ? gotoFiles?.files : undefined}
          error={gotoFiles?.cwd === cwd ? gotoFiles?.error : undefined}
          recent={peekRecent()}
          onPick={(r) => openPeek({ ...r, markLabel: 'location' })}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay?.kind === 'palette' && <Palette commands={commands} initial={overlay.q} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'keys' && <ShortcutSheet onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'memory' && client && (
        <MemoryPage
          client={client}
          cwd={detail?.meta.worktree?.root ?? cwd ?? ''}
          home={home}
          tab={overlay.tab}
          session={detail ? { id: detail.meta.id, memory: detail.memory, memoryOverride: detail.memoryOverride, busy: state.busy, learningPending: detail.learningPending, keptOut: detail.meta.keepOutOfPastChats, experience: detail.experience, experienceOverride: detail.experienceOverride, experienceBlockedByMemory: detail.experienceBlockedByMemory } : undefined}
          onSessionMemory={detail ? setSessionMemory : undefined}
          onSessionLessons={detail ? (v: boolean | null) => chatLessonsRef.current(detail.meta.id, v) : undefined}
          onKeepOut={(id, keep) => setKeptOut(id, keep)}
          onChange={onMemoryChange}
          experience={experience}
          onExperienceChange={onExperienceChange}
          onOpenSession={(id) => void openPastChat(id)}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay?.kind === 'about' && (
        <AboutPage version={config?.version} onClose={() => setOverlay(null)}>
          {window.agent.dataFolder && <DataFolderSection />}
          {window.agent.diagnostics && <DiagnosticsSection diag={diag} onFeedback={() => setOverlay({ kind: 'feedback', from: 'about' })} onTour={() => (setOverlay(null), setTour(0))} />}
          {window.agent.licenses && <LicensesSection startOpen={overlay.licenses} />}
        </AboutPage>
      )}
      {overlay?.kind === 'feedback' && <FeedbackDialog diag={diag} version={config?.version} onClose={() => setOverlay(overlay.from === 'about' ? { kind: 'about' } : null)} />}
      {tour !== null && !overlay && (
        <OnboardingTour step={tour} config={config} diag={diag} theme={theme} lang={lang} onStep={tourStep} onClose={closeTour} onConnect={() => setOverlay({ kind: 'connections' })} onOpenFolder={() => void newSession()} />
      )}
      {overlay?.kind === 'codeIndex' && client && <CodeIndexPage client={client} cwd={detail?.meta.worktree?.root ?? cwd ?? ''} home={home} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'languageServers' && client && <LanguageServersPage client={client} cwd={detail?.meta.worktree?.root ?? cwd ?? ''} home={home} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'sandbox' && client && <SandboxPage client={client} cwd={cwd ?? home ?? ''} home={home} onChange={onSandboxChange} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'usage' && client && (
        <UsageDialog client={client} cwd={cwd} home={home} onClose={() => setOverlay(null)} onOpenSession={(id) => (setOverlay(null), void open(client, id))} />
      )}
      {overlay?.kind === 'roleModels' && client && (
        <RoleModelsPage client={client} cwd={cwd ?? home ?? ''} home={home} providers={config?.providers ?? []} mainModel={pick ? `${pick.provider}/${pick.model}` : undefined} onRelayChange={() => {
            const id = detail?.meta.id
            if (id) void client.getSession(id).then((d) => setDetail((cur) => (cur && cur.meta.id === id ? { ...cur, visionRelay: d.visionRelay } : cur)), () => {})
          }}
          onClose={() => setOverlay(null)} />
      )}
      {overlay?.kind === 'connections' && client && (
        <ConnectionsPage client={client} onClose={() => setOverlay(null)} onChanged={() =>
            void client.config().then((cfg) => {
              setConfig(cfg)
              const rec = reconcilePickAfterConnectionsChange(pick, cfg.providers, { coding: true })
              if (!rec.keep && rec.nextValue && (!detail || !state.busy)) void setModel(rec.nextValue, cfg.providers)
            }, () => {})
          }
        />
      )}
      {saveAsSkill && client && cwd && (
        <SaveAsSkillDialog
          client={client}
          cwd={cwd}
          text={saveAsSkill.text}
          onClose={() => setSaveAsSkill(null)}
          onSaved={(name) => {
            setSaveAsSkill(null)
            setNotice(t('Created skill {name}', { name }))
            setOverlay({ kind: 'extensions', library: true })
          }}
          onOpenLibrary={() => {
            setSaveAsSkill(null)
            setOverlay({ kind: 'extensions', library: true })
          }}
        />
      )}
      {overlay?.kind === 'extensions' && client && (
        <ExtensionsPage
          client={client}
          cwd={cwd}
          home={home}
          mcp={mcp?.cwd === cwd ? mcp?.data : undefined}
          skills={skills?.cwd === cwd ? skills?.list : undefined}
          used={usedSkills}
          initialCategory={overlay.cat}
          initialLibrary={overlay.library}
          onClose={() => setOverlay(null)}
          onRestartMcp={(name) => void restartMcp(name)}
          onChanged={() => cwd && (void loadSkills(cwd, skSid, pickKey), loadPlugins(cwd), void loadMcp(cwd))}
          onUse={(text) => {
            setOverlay(null)
            setDraft(text)
            requestAnimationFrame(() => {
              const ta = document.querySelector<HTMLTextAreaElement>('.composer textarea')
              ta?.focus()
              ta?.setSelectionRange(text.length, text.length)
            })
          }}
        />
      )}
      {overlay?.kind === 'review' && client && detail && (
        <ReviewDialog
          key={`${detail.meta.id}:${overlay.scope}:${overlay.index ?? ''}`}
          client={client}
          sessionId={detail.meta.id}
          busy={state.busy}
          initial={overlay}
          mode={diffMode}
          setMode={setDiffMode}
          comments={reviewNotes[detail.meta.id] ?? []}
          setComments={(f) => setReviewNotes((m) => ({ ...m, [detail.meta.id]: f(m[detail.meta.id] ?? []) }))}
          onSend={(text) => {
            const id = detail.meta.id
            const kept = reviewNotes[id] ?? []
            setReviewNotes((m) => ({ ...m, [id]: [] }))
            setOverlay(null)
            // a failed send puts the comments back so nothing typed is lost
            void sendReview(text).then((ok) => !ok && setReviewNotes((m) => ({ ...m, [id]: kept })))
          }}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay?.kind === 'goal' && client && detail && <GoalDialog initial={overlay.draft} onStart={startGoal} onClose={() => setOverlay(null)} />}
      <RiskSwitchesHost client={client} />
      {overlay?.kind === 'security' && client && <SecuritySettingsPage client={client} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'selfImprove' && client && <SelfImprovePage client={client} cwd={detail?.meta.cwd ?? cwd} tab={overlay.tab} target={overlay.target} onClose={() => setOverlay(null)} />}
      {(overlay?.kind === 'rewind' || overlay?.kind === 'timeline') && rewindOverlay(overlay)}
    </div>
    </PastChatOpenContext.Provider>
    </PeekCtx.Provider>
    </ToolImageContext.Provider>
  )
}
