import type { ChatState } from '@ode/client'
import type { ProviderInfo } from '@ode/server'
import { PaperPlane } from './FoldInk'
import './fold-ink.css'
import { ListChecks, ArrowDown, ArrowUp, BookmarkPlus, Bot, Brain, BrainOff, GraduationCap, X, ChevronDown, Columns2, Eye, FilePen, FolderOpen, Hand, ImagePlus, Maximize2, MessageSquarePlus, Minimize2, Paperclip, Unlock, PanelRightClose, Plus, Shield, ShieldAlert, ShieldCheck, ShieldOff, Sparkles, Square, Zap } from 'lucide-react'
import type { SandboxChip } from '../lib/sandbox'
import type { MemoryChip } from '../lib/memory'
import { applySkillPick, skillMenuItems } from '../lib/skill-chip'
import { noRememberTitle } from '../lib/no-remember'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { applyPick, findCommand, findTrigger, rankCommands, rankOptions, rankPaths, shownName, type PathEntry, type SlashCommand, type Trigger } from '../lib/picker'
import { ComposerPicker, type PickerRow } from './Picker'
import { ContextRing } from './Compaction'
import { Kbd, Menu } from './Menu'
import { defaultLevelFor, effectiveLevel, THINKING_INFO, thinkingBars, type Thinking } from '../lib/thinking'
import { restStopIndex } from './FluidSlider'
import { ModelPicker } from './ModelPicker'
import { modKey } from './hooks'
import { defaultPickId, modelChipLabel, modelChipShort, modelPickerItems } from '../lib/model-picker'
import { openConnections } from './Welcome'

import { useContentWidth } from './Topbar'
import { usePendingCard } from './pending-card'
import { showPendingStrip } from '../lib/pending-strip'
import { planComposerBar, shortModelName } from '../lib/composer-bar'
import { composerAddBadge } from '../lib/composer-add'
import type { CodingLayout } from '../lib/mode-layout'
import { deliveryForKey, type Delivery } from '../lib/queue'
import { canSend, dragHasFiles, type Attachment } from '../lib/attachments'
import { COMPOSER_ACCEPT, type DroppedFileChip } from '../lib/session-drafts'
import { AttachmentChips, DropOverlay, FileAttachmentChips } from './Attachments'
import { t, tmap } from '../i18n'

/** ui-simple: skills listed right in the + menu; the rest are behind 「Use a skill…」 (the command palette) */
export const PLUS_SKILLS = 4

const SANDBOX_ICON: Record<SandboxChip['tone'], React.ReactNode> = {
  on: <ShieldCheck size={13} />,
  ro: <Shield size={13} />,
  off: <ShieldOff size={13} />,
  warn: <ShieldAlert size={13} />,
}

export const MODE_LABEL: Record<string, string> = tmap({ default: 'Ask', plan: 'Plan', acceptEdits: 'Accept edits', auto: 'Auto', fullAccess: 'Full access' })
export const MODE_HINT: Record<string, string> = tmap({
  default: 'Ask before edits and commands',
  plan: 'Read-only: explore and propose a plan',
  acceptEdits: 'Apply edits automatically, ask before commands',
  auto: 'Run everything except denied rules',
  fullAccess: 'True Codex-style full access: no Approve prompts (only your deny rules block)',
})
export const MODE_ICON: Record<string, React.ReactNode> = {
  default: <Hand size={14} />,
  plan: <Eye size={14} />,
  acceptEdits: <FilePen size={14} />,
  auto: <Zap size={14} />,
  fullAccess: <Unlock size={14} />,
}

/** Five rising bars, filled up to the thinking level (0 = off / provider default). */
export function EffortMeter({ level, muted }: { level?: Thinking | null; muted?: boolean }) {
  const n = thinkingBars(level)
  return (
    <span className={`effort ${muted ? 'muted' : ''}`} aria-hidden>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= n ? 'on' : ''} />
      ))}
    </span>
  )
}

export type ComposerHandle = { focus(): void; /** put text at the caret */ insert(text: string): void }

export const Composer = forwardRef<
  ComposerHandle,
  {
    draft: string
    /** The expanded writing surface is local to one Fold conversation. */
    foldSession?: string
    planning?: { armed: boolean; onToggle(): void; blocked?: string; locked?: boolean }
    setDraft(s: string): void
    /** send the draft, or `text` when given (used when a picked command runs at once) */
    onSend(text?: string): void
    /** Keep editing available while optional routing information loads. */
    sendBlocked?: boolean
    /** `/` commands: builtins + skills */
    commands?: SlashCommand[]
    /** workspace files for `@` mentions, loaded on first use */
    loadFiles?: () => Promise<PathEntry[]>
    onStop(): void
    /** while busy: queue the draft for after the turn, or steer the running turn with it */
    onDeliver?(d: Delivery): void
    /** the pending-message panel (steering / queued), shown above the box */
    queue?: React.ReactNode
    busy: boolean
    disabled: boolean
    /** the agent waits on the user: a tool approval or an AskUserQuestion */
    pending?: 'approval' | 'question'
    /** the pending approval is to run a command outside the sandbox (allow once / deny only) */
    escalation?: boolean
    /** sandbox chip next to the mode chip (undefined hides it) */
    sandbox?: SandboxChip
    onSandbox?: () => void
    /** memory chip (undefined hides it) */
    memory?: MemoryChip
    /** the "Don't remember this message" switch (undefined hides it) */
    noRemember?: { armed: boolean; onToggle(): void }
    onMemory?: () => void
    mode?: string
    modes: string[]
    setMode(m: string): void
    model?: string
    providers: ProviderInfo[]
    setModel(v: string): void
    /** P5: ensure OS Keychain keys are unlocked and `/api/config` refreshed when opening an empty/unavailable picker */
    onEnsureModels?(): void
    /** current thinking level (null/undefined = provider default) */
    thinking?: Thinking | null
    /** levels the current provider accepts; empty hides the control */
    thinkingLevels?: Thinking[]
    setThinking?(t: Thinking | null): void
    usage: ChatState['usage']
    context?: ChatState['context']
    onCompact?: () => void
    /** open the usage dashboard */
    onUsage?: () => void
    onOpenFolder(): void
    onNewHere?: () => void
    onSkills(): void
    /** save selection / last reply as a skill */
    onSaveAsSkill?(): void
    /** images waiting to be sent with the next message */
    attachments?: Attachment[]
    /** non-image files (PDF, CSV, Markdown, JSON, code) dropped or picked into the composer */
    attachedFiles?: DroppedFileChip[]
    /** pasted, dropped or picked files (the parent filters, reads and limits them) */
    onAttach?(files: File[]): void
    onRemoveAttachment?(id: string): void
    onRemoveFile?(id: string): void
    /** does the session's model see images (undefined = unknown) */
    vision?: boolean
    /** relay model that describes images for a text-only model */
    visionRelay?: string
    relayName?: (id: string) => string
    /** layout prefs folded into the + menu */
    layout?: {
      coding: CodingLayout
      setCoding(layout: CodingLayout): void
    }
  }
>(function Composer(p, ref) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const fold = !!p.foldSession
  const [writing, setWriting] = useState(false)
  const expanded = fold && writing && !p.busy && !p.disabled
  useLayoutEffect(() => { setWriting(false) }, [p.foldSession, p.busy, p.disabled])
  const expandTitle = expanded ? t('Collapse writing area') : t('Expand writing area')
  const sendKey = modKey() === '⌘' ? '⌘ Enter' : 'Ctrl + Enter'
  const fileInput = useRef<HTMLInputElement>(null)
  const atts = p.attachments ?? []
  const docFiles = p.attachedFiles ?? []
  const totalAttached = atts.length + docFiles.length
  // a counter, because dragenter/dragleave fire for every child the pointer crosses
  const dragDepth = useRef(0)
  const [dropping, setDropping] = useState(false)
  const canAttach = !!p.onAttach && !p.disabled
  const fileList = (list: FileList | null | undefined) => [...(list ?? [])]
  const draftRef = useRef(p.draft)
  draftRef.current = p.draft
  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    insert: (text: string) => {
      const el = ta.current
      const cur = draftRef.current
      const at = el ? (el.selectionStart ?? cur.length) : cur.length
      const r = { text: cur.slice(0, at) + text + cur.slice(at), caret: at + text.length }
      p.setDraft(r.text)
      requestAnimationFrame(() => {
        const e = ta.current
        if (e) (e.focus(), e.setSelectionRange(r.caret, r.caret))
      })
    },
  }))
  // auto-grow up to 8 lines, then scroll; never collapse below 1 line + vertical padding when hidden
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    const dock = fold ? el.closest<HTMLElement>('.composer-dock') : null
    const chromeHeight = () => dock ? dock.offsetHeight - el.offsetHeight : 0
    const syncHeight = () => {
      const room = Math.floor(window.innerHeight * 0.7) - chromeHeight()
      const scroll = el.scrollTop
      const atEnd = el.selectionStart === el.value.length
      el.style.height = 'auto'
      const cs = getComputedStyle(el)
      const lh = parseFloat(cs.lineHeight) || 22
      const px = (v: string, fallback: number) => Number.isFinite(parseFloat(v)) ? parseFloat(v) : fallback
      const pad = px(cs.paddingTop, 14) + px(cs.paddingBottom, 6)
      // Keep the classic hidden mount at its 42px minimum. In Fold, margins outside
      // the scrolling text provide the whitespace, so the viewport is whole lines.
      const line = Math.max(fold ? 0 : 42, Math.ceil(lh + pad))
      const target = expanded ? Math.min(350, window.innerHeight * 0.36) : Math.min(lh * 8, window.innerHeight * 0.23)
      const rows = Math.max(1, Math.floor(Math.min(room - pad, target) / lh))
      const maxH = fold ? Math.round(lh * rows + pad) : Math.min(px(cs.maxHeight, Infinity), Math.ceil(lh * 8 + pad))
      const minH = expanded ? maxH : line
      const raw = el.scrollHeight
      el.style.height = `${Math.max(minH, Math.min(raw || minH, maxH))}px`
      el.style.overflowY = raw > maxH ? 'auto' : 'hidden'
      if (!p.draft) el.scrollTop = 0
      else if (fold && raw > maxH) el.scrollTop = atEnd ? raw : scroll
    }
    syncHeight()
    let lastW = el.clientWidth
    let lastChrome = chromeHeight()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (el.clientWidth === lastW && lastChrome === chromeHeight()) return
      lastW = el.clientWidth
      lastChrome = chromeHeight()
      syncHeight()
    })
    ro?.observe(el)
    if (dock) ro?.observe(dock)
    if (fold) window.addEventListener('resize', syncHeight)
    return () => {
      ro?.disconnect()
      if (fold) window.removeEventListener('resize', syncHeight)
    }
  }, [p.draft, p.disabled, fold, expanded])
  useEffect(() => {
    if (!p.disabled && !p.pending) ta.current?.focus()
  }, [p.disabled, p.pending])
  // ---- inline pickers (`/` commands, `@` files) ----
  const [caret, setCaret] = useState(0)
  const [active, setActiveState] = useState(0)
  // a ref too, so a fast ↓ then ↵ picks the row just highlighted even before React re-renders
  const activeRef = useRef(0)
  const setActive = (v: number | ((a: number) => number)) => {
    activeRef.current = typeof v === 'function' ? v(activeRef.current) : v
    setActiveState(activeRef.current)
  }
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [files, setFiles] = useState<{ list: PathEntry[]; loading: boolean; for?: unknown }>({ list: [], loading: false })
  const commands = p.commands ?? []
  // true while an IME composes (pinyin is in the draft); the command menu then filters by pinyin too
  const [composing, setComposing] = useState(false)
  const trig = p.disabled ? null : findTrigger(p.draft, caret, commands, { composing })
  const trigKey = trig ? `${trig.kind}:${trig.start}` : null
  const open = !!trig && trigKey !== dismissed
  // (re)load the file list each time an `@` mention starts; the server caches it for a few seconds
  useEffect(() => {
    if (trig?.kind !== 'mention' || !p.loadFiles) return
    let live = true
    const load = p.loadFiles
    setFiles((f) => (f.for !== load ? { list: [], loading: true, for: load } : { ...f, loading: !f.list.length }))
    load().then(
      (list) => live && setFiles({ list, loading: false, for: load }),
      () => live && setFiles((f) => ({ ...f, loading: false })),
    )
    return () => {
      live = false
    }
  }, [trigKey, p.loadFiles]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo<PickerRow[]>(() => {
    if (!trig) return []
    if (trig.kind === 'command') return rankCommands(commands, trig.query).map((r) => ({ kind: 'command', r }))
    if (trig.kind === 'option') {
      const cmd = findCommand(commands, trig.command)
      const cur = trig.command === 'mode' ? p.mode ?? 'default' : trig.command === 'model' ? p.model : trig.command === 'think' ? (p.thinking ?? 'default') : undefined
      return rankOptions(cmd?.options ?? [], trig.query).map((r) => ({
        kind: 'option',
        command: trig.command,
        r,
        current: r.item.value === cur,
        icon:
          trig.command === 'mode' ? (
            <span className={`mode-ic ${r.item.value}`}>{MODE_ICON[r.item.value]}</span>
          ) : trig.command === 'model' ? (
            <Bot size={14} />
          ) : trig.command === 'think' ? (
            <EffortMeter level={r.item.value === 'default' ? null : (r.item.value as Thinking)} muted={r.item.value === 'default'} />
          ) : undefined,
      }))
    }
    return rankPaths(files.list, trig.query, 50).map((r) => ({ kind: 'path', r }))
  }, [trig?.kind, trig?.query, (trig as any)?.command, commands, files.list, p.mode, p.model, p.thinking]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setActive(0), [trigKey, trig?.query]) // eslint-disable-line react-hooks/exhaustive-deps
  const syncCaret = () => ta.current && setCaret(ta.current.selectionStart ?? 0)
  const put = (t: Trigger, insert: string, space: boolean) => {
    const r = applyPick(p.draft, t, insert, space)
    p.setDraft(r.text)
    setCaret(r.caret)
    requestAnimationFrame(() => {
      const el = ta.current
      if (el) (el.focus(), el.setSelectionRange(r.caret, r.caret))
    })
    return r.text
  }
  function pick(i: number, how: 'enter' | 'tab' | 'click') {
    const row = rows[i]
    if (!row || !trig) return
    if (row.kind === 'path') {
      const e = row.r.item
      put(trig, `@${e.path}`, !e.dir)
      return
    }
    if (row.kind === 'option') {
      const text = put(trig, row.r.item.value, false)
      if (how !== 'tab') p.onSend(text)
      return
    }
    const c = row.r.item
    if (c.options?.length || c.kind === 'skill' || how === 'tab' || (c.args && !c.args.startsWith('['))) {
      put(trig, `/${shownName(c)}`, true)
      return
    }
    // runnable as is (no args or optional ones): run on Enter/click
    const text = put(trig, `/${shownName(c)}`, false)
    p.onSend(text)
  }
  const optCmd = trig?.kind === 'option' ? findCommand(commands, trig.command) : undefined
  const pickerTitle = !trig ? '' : trig.kind === 'command' ? t('Commands') : trig.kind === 'option' ? `/${optCmd ? shownName(optCmd) : trig.command}` : t('Files and folders')
  const pickerEmpty = !trig
    ? ''
    : trig.kind === 'mention'
      ? trig.query
        ? t('No files match “{q}”', { q: trig.query })
        : t('No files in this folder')
      : t('Nothing matches “{q}”', { q: trig.query })

  const modelName = (p.model ?? '').split('|').slice(1).join('|')
  // one group per provider / saved connection (enabled models only); feat/model-picker: one popover
  // the menu lists connected models only; the pill still names a current model that is no longer connected
  const modelItems = modelPickerItems(p.providers, p.model, { coding: true, connectedOnly: true })
  const modelGone = !!p.model?.includes('|') && !modelItems.some((it) => it.id === p.model)
  const chipModel = modelChipLabel(p.providers, p.model) || modelName
  // the chip shows a short name (no vendor prefix / variant tail); the full one is in the tooltip
  const chipShort = shortModelName(modelChipShort(p.providers, p.model) || chipModel)
  const levels = p.thinkingLevels ?? []
  const effortChip = !!(p.setThinking && levels.length >= 2)
  const think = levels.length ? effectiveLevel(levels, p.thinking) : null
  const bar0 = (p.model ?? '').indexOf('|')
  const defLevel = levels.length && bar0 > 0 ? defaultLevelFor(p.providers, p.model!.slice(0, bar0), modelName) : null
  const restThink = effortChip ? (levels[restStopIndex(levels, think, defLevel)] ?? null) : null
  // the level shown on the pill: the pick, else the provider's known default, else the resting stop (Codex style)
  const shownThink = think ?? (defLevel && levels.includes(defLevel) ? defLevel : restThink)
  const mode = p.mode ?? 'default'
  const u = p.usage
  // fold the bottom row's chrome when the chat column is narrow (side panel open)
  const barRef = useRef<HTMLDivElement>(null)
  const barW = useContentWidth(barRef)
  // the plan estimates widths; when the real row still overflows (fonts, extra chips), fold further by the
  // measured excess until it fits. Reset whenever the row width changes.
  const [slack, setSlack] = useState(0)
  const slackW = useRef(0)
  useLayoutEffect(() => {
    const el = barRef.current
    if (!el || !(barW > 0)) return
    // a wider row starts over from the plan alone
    if (barW > slackW.current + 8 && slack) {
      slackW.current = barW
      return setSlack(0)
    }
    const over = el.scrollWidth - el.clientWidth
    if (over > 1 && slack < barW) {
      slackW.current = barW
      setSlack((x) => x + over + 4)
    }
  })
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingCard = usePendingCard(rootRef, p.pending)
  const showDeliver = !!(p.busy && (p.draft.trim() || totalAttached > 0) && p.onDeliver)
  const skillList = (p.commands ?? []).filter((c) => c.kind === 'skill').map((c) => ({ name: c.name, description: c.description ?? '' }))
  const sandboxOnBar = !!p.sandbox && (p.sandbox.tone === 'warn' || p.sandbox.tone === 'off')
  const bar = planComposerBar({
    width: barW > 0 ? Math.max(1, barW - slack) : 0,
    mode: MODE_LABEL[mode] ?? mode,
    model: chipShort,
    think: shownThink ? t(THINKING_INFO[shownThink].label) : '',
    effortChip: false, // the level sits inside the model pill
    ring: p.context ? `${Math.round(((p.context.tokens || 0) / Math.max(1, p.context.window || 1)) * 100)}%` : '',
    usage: '', // ui-simple: the token / cost readout is in the context ring's tooltip
    deliver: showDeliver,
    sandbox: sandboxOnBar ? p.sandbox?.label : undefined,
    memory: fold ? undefined : p.memory?.label,
    noRemember: !fold && !!p.noRemember,
  })
  // Fold keeps both memory controls in +. The per-message privacy banner stays in the sheet.
  const memoryOnBar = !fold && !!p.memory && bar.showMemory
  const onBar = { noRemember: !fold && !!p.noRemember && bar.showNoRemember }
  // + badge: layout folded away, or no-remember when overflowed off the bar
  const addBadge = composerAddBadge({
    noRememberArmed: !!(p.noRemember?.armed && !onBar.noRemember),
    layout: p.layout ? { coding: p.layout.coding } : undefined,
  })
  // the strip repeated the approval/question card right above it; now it shows only while the card is out
  // of view, with a button that brings it back. Screen readers still hear the status line.
  const strip = showPendingStrip(p.pending, pendingCard.inView)
  const sendButton = p.busy ? (
    <button type="button" className="send stop" onClick={p.onStop} aria-label={t('Stop')} title={t('Stop (Esc)')}>
      <Square size={12} fill="currentColor" />
    </button>
  ) : (
    <button type="button" className="send" onClick={() => p.onSend()} disabled={p.sendBlocked || !canSend(p.draft, totalAttached, p.disabled)}
      aria-label={t('Send')} title={expanded ? t('Send with {key}', { key: sendKey }) : t('Send (Enter)')}>
      {fold ? <PaperPlane /> : <ArrowUp size={16} strokeWidth={2.4} />}
    </button>
  )
  const jumpBtn = pendingCard.hasCard && (
    <button type="button" className="strip-jump" onClick={pendingCard.jump} data-testid="approval-strip-jump">
      {p.pending === 'question' ? t('Show question') : t('Show it')} <ArrowDown size={12} aria-hidden />
    </button>
  )
  return (
    <div ref={rootRef} className={`composer ${p.disabled ? 'disabled' : ''}`}>
      {p.pending && !strip && (
        <span className="sr-only" role="status">
          {p.pending === 'question' ? t('The agent is waiting for your answer') : t('Waiting for your approval')}
        </span>
      )}
      {strip && p.pending === 'question' && (
        <div className="approval-strip question" role="status">
          <span className="pulse" /> {t('The agent is waiting for your answer')}
          {jumpBtn}
          <span className="grow" />
          <span className="keys">
            <Kbd>↵</Kbd> {t('send')} <Kbd>Esc</Kbd> {t('skip')}
          </span>
        </div>
      )}
      {strip && p.pending === 'approval' && p.escalation && (
        <div className="approval-strip escalation" role="status">
          <span className="pulse" /> {t('The agent wants to run a command outside the sandbox')}
          {jumpBtn}
          <span className="grow" />
          <span className="keys">
            <Kbd>↵</Kbd> {t('allow once')} <Kbd>Esc</Kbd> {t('deny')}
          </span>
        </div>
      )}
      {strip && p.pending === 'approval' && !p.escalation && (
        <div className="approval-strip" role="status">
          <span className="pulse" /> {t('Waiting for your approval')}
          {jumpBtn}
          <span className="grow" />
          <span className="keys">
            <Kbd>↵</Kbd> {t('allow once')} <Kbd>{`${modKey()}↵`}</Kbd> {t('always')} <Kbd>Esc</Kbd> {t('deny')}
          </span>
        </div>
      )}
      {p.queue}
      {open && trig && (
        <ComposerPicker
          title={pickerTitle}
          rows={rows}
          active={active}
          setActive={setActive}
          onPick={pick}
          empty={pickerEmpty}
          loading={trig.kind === 'mention' && files.loading}
          footer={trig.kind === 'mention' && files.list.length ? `${rows.length < files.list.length ? `${rows.length} / ` : ''}${files.list.length.toLocaleString()}` : undefined}
        />
      )}
      <div
        className={`composer-box ${dropping ? 'dropping' : ''}`}
        onDragEnter={(e) => {
          if (!canAttach || !dragHasFiles(e.dataTransfer?.types)) return
          e.preventDefault()
          dragDepth.current++
          setDropping(true)
        }}
        onDragOver={(e) => {
          if (!canAttach || !dragHasFiles(e.dataTransfer?.types)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={() => {
          if (!dropping) return
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (!dragDepth.current) setDropping(false)
        }}
        onDrop={(e) => {
          if (!canAttach || !dragHasFiles(e.dataTransfer?.types)) return
          e.preventDefault()
          dragDepth.current = 0
          setDropping(false)
          const files = fileList(e.dataTransfer.files)
          if (files.length) p.onAttach!(files)
          ta.current?.focus()
        }}
      >
        {dropping && <DropOverlay />}
        {p.onAttach && (
          <input
            ref={fileInput}
            type="file"
            className="att-input"
            accept={COMPOSER_ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              const files = fileList(e.target.files)
              e.target.value = ''
              if (files.length) p.onAttach!(files)
              ta.current?.focus()
            }}
          />
        )}
        <div className={fold ? `fold-letter${expanded ? ' expanded' : ''}` : 'composer-contents'}>
          {fold && p.planning?.armed && (
            <div className="fold-plan-note" role="status">
              <ListChecks size={15} aria-hidden />
              <strong>{t('Plan then execute')}</strong>
              <span>{p.planning.blocked ?? t('Once, with current permissions. Extra model calls may apply.')}</span>
              <button type="button" disabled={p.planning.locked} onClick={p.planning.onToggle} aria-label={t('Cancel planning')}><X size={14} /></button>
            </div>
          )}
          {p.noRemember?.armed && (
            <div className="no-remember-pill" data-testid="no-remember-pill" role="status">
              <BrainOff size={13} aria-hidden />
              <span className="nr-title">{t('This message won’t be remembered')}</span>
              <span className="nr-sub">{t('Nothing from it is suggested or saved as a memory · only this message')}</span>
              <button className="nr-x" onClick={p.noRemember.onToggle} aria-label={t('Remember this message as usual')} title={t('Remember this message as usual')}>
                <X size={12} />
              </button>
            </div>
          )}
          <AttachmentChips list={atts} vision={p.vision} relay={p.visionRelay} relayName={p.relayName} onRemove={(id) => p.onRemoveAttachment?.(id)} disabled={p.disabled} />
          <FileAttachmentChips files={docFiles} onRemove={(id) => p.onRemoveFile?.(id)} disabled={p.disabled} />
          <div className="ta-wrap" onMouseDown={e => {
            if (fold && e.target === e.currentTarget) {
              e.preventDefault()
              ta.current?.focus()
            }
          }}>
            {fold && p.onAttach && <button type="button" className="fold-attach" disabled={!canAttach}
              onClick={() => fileInput.current?.click()} title={t('Attach files or images')} aria-label={t('Attach files or images')}>
              <Paperclip size={18} strokeWidth={1.65} />
            </button>}
            <textarea
              ref={ta}
              rows={1}
              placeholder={p.disabled ? t('Open a folder to start') : p.busy ? t('Queue a follow-up (↵) or steer this turn ({key})', { key: `${modKey()}↵` }) : fold ? t('What shall we do next?') : t('Ask anything, or describe a change')}
              value={p.draft}
              disabled={p.disabled}
              aria-label={t('Message')}
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? 'cpick-list' : undefined}
              aria-activedescendant={open && rows.length ? `cpick-${active}` : undefined}
              aria-autocomplete="list"
              onChange={(e) => {
                p.setDraft(e.target.value)
                setCaret(e.target.selectionStart ?? e.target.value.length)
                if (dismissed) setDismissed(null)
              }}
              onPaste={(e) => {
                // pasted pictures become attachments; pasted text is left to the textarea
                const files = fileList(e.clipboardData?.files).filter((f) => f.type.startsWith('image/'))
                if (!files.length || !canAttach) return
                e.preventDefault()
                p.onAttach!(files)
              }}
              onSelect={syncCaret}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => (setComposing(false), syncCaret())}
              onBlur={(e) => {
                if ((e.relatedTarget as HTMLElement | null)?.closest?.('.cpick')) return
                setDismissed(trigKey)
              }}
              onFocus={() => (syncCaret(), setDismissed(null))}
              onKeyDown={(e) => {
                if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                  e.stopPropagation()
                  return
                }
                if (e.key === 'Enter' && e.repeat && !e.shiftKey) return e.preventDefault()
                if (open) {
                  const n = rows.length
                  if (e.key === 'ArrowDown' && n) return (e.preventDefault(), setActive((a) => (a + 1) % n))
                  if (e.key === 'ArrowUp' && n) return (e.preventDefault(), setActive((a) => (a - 1 + n) % n))
                  if (e.key === 'Escape') return (e.preventDefault(), e.stopPropagation(), setDismissed(trigKey))
                  if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && n) {
                    e.preventDefault()
                    e.stopPropagation()
                    return pick(Math.min(activeRef.current, n - 1), e.key === 'Tab' ? 'tab' : 'enter')
                  }
                }
                if (expanded && e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  return setWriting(false)
                }
                if (expanded && e.key === 'Enter' && !e.metaKey && !e.ctrlKey) return
                const d = deliveryForKey({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing }, p.busy)
                if (d) {
                  e.preventDefault()
                  if (d === 'send') { if (!p.sendBlocked) p.onSend() }
                  else if (p.draft.trim() || totalAttached > 0) p.onDeliver?.(d)
                }
              }}
            />
            {fold && !p.busy && <button type="button" className="fold-expand" title={expandTitle}
              aria-label={expandTitle} aria-expanded={expanded} disabled={p.disabled}
              onClick={() => { setWriting(!expanded); ta.current?.focus({ preventScroll: true }) }}>
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>}
            {fold && sendButton}
          </div>
          {expanded && <div className="fold-writing-hint" role="status">{t('Enter for a new line · {key} to send', { key: sendKey })}</div>}
        </div>
        <div className={`composer-bar slim ${bar.modeCompact ? 'mode-compact' : ''}`} ref={barRef}>
          <Menu
            label={t('Add')}
            placement="top"
            width={300}
            items={[
              { id: 'folder', label: t('Open folder…'), icon: <FolderOpen size={14} />, section: t('Session') },
              ...(p.onNewHere ? [{ id: 'new', label: t('New session in this folder'), icon: <MessageSquarePlus size={14} />, hint: `${modKey()}N`, section: t('Session') }] : []),
              ...(p.onAttach ? [{ id: 'image', label: t('Attach files or images…'), description: t('Images, PDF, CSV, Markdown, JSON or code'), icon: <ImagePlus size={14} />, disabled: !canAttach, section: t('Attach') }] : []),
              ...(fold && p.planning ? [{ id: 'plan-first', label: t('Plan then execute'),
                description: p.planning.blocked ?? t('Start this task with a checklist. Keep current permissions.'),
                section: t('Tools'), icon: <ListChecks size={14} />, checked: p.planning.armed,
                disabled: p.disabled || p.planning.locked || !!p.planning.blocked && !p.planning.armed }] : []),
              ...(p.sandbox && !sandboxOnBar
                ? [{ id: 'sandbox', label: t('Sandbox: {label}', { label: t(p.sandbox.label) }), description: t(p.sandbox.title), icon: SANDBOX_ICON[p.sandbox.tone], disabled: !p.onSandbox, section: t('Tools') }]
                : []),
              ...(p.memory && !memoryOnBar
                ? [{ id: 'memory', label: t('Memory: {label}', { label: p.memory.label }), description: p.memory.title, icon: <Brain size={14} />, disabled: !p.onMemory, section: t('Tools') }]
                : []),
              ...(!onBar.noRemember && p.noRemember
                ? [
                    {
                      id: 'no-remember',
                      label: t('Don’t remember this message'),
                      description: noRememberTitle(p.noRemember.armed),
                      icon: <BrainOff size={14} />,
                      checked: p.noRemember.armed,
                      disabled: p.disabled,
                      section: t('Tools'),
                    },
                  ]
                : []),
              // ui-simple: skills are picked from here (the bar's skill chip is gone)
              ...skillMenuItems(skillList).slice(0, PLUS_SKILLS).map((it) => ({
                id: `skill:${it.id}`,
                label: it.label,
                description: it.description,
                icon: <Sparkles size={14} />,
                section: t('Skills'),
              })),
              ...(skillList.length === 0 || skillList.length > PLUS_SKILLS
                ? [{ id: 'skill', label: t('Use a skill…'), ...(skillList.length ? { hint: String(skillList.length) } : {}), icon: <Sparkles size={14} />, disabled: p.disabled, section: t('Skills') }]
                : []),
              ...(p.onSaveAsSkill
                ? [{ id: 'save-skill', label: t('Save as skill…'), description: t('Save selection or last reply to your skills library'), icon: <BookmarkPlus size={14} />, disabled: p.disabled, section: t('Skills') }]
                : []),
              ...(p.layout
                ? [
                    {
                      id: 'layout-workbench',
                      label: t('Side by side'),
                      description: t('Side by side: chat and files'),
                      icon: <Columns2 size={14} />,
                      checked: p.layout.coding === 'workbench',
                      section: t('Chat layout'),
                    },
                    {
                      id: 'layout-chat',
                      label: t('Chat focused'),
                      description: t('hide the side panel by default'),
                      icon: <PanelRightClose size={14} />,
                      checked: p.layout.coding === 'chat',
                      section: t('Chat layout'),
                    },
                  ]
                : []),
            ]}
            onSelect={(id) => {
              if (id === 'folder') return p.onOpenFolder()
              if (id === 'new') return p.onNewHere?.()
              if (id === 'image') return fileInput.current?.click()
              if (id === 'sandbox') return p.onSandbox?.()
              if (id === 'plan-first') return p.planning?.onToggle()
              if (id === 'memory') return p.onMemory?.()
              if (id === 'no-remember') return p.noRemember?.onToggle()
              if (id === 'skill') return p.onSkills()
              if (id === 'save-skill') return p.onSaveAsSkill?.()
              if (id === 'layout-workbench') return p.layout?.setCoding('workbench')
              if (id === 'layout-chat') return p.layout?.setCoding('chat')
              if (id.startsWith('skill:')) {
                const name = id.slice(6)
                const r = applySkillPick(p.draft, name)
                if (r.kind === 'send') p.onSend(r.text)
                else {
                  p.setDraft(r.text)
                  requestAnimationFrame(() => ta.current?.focus())
                }
              }
            }}
            trigger={({ toggle, ref, ...a }) => (
              <button
                ref={ref}
                {...a}
                type="button"
                className={`icon-btn round composer-add ${addBadge ? 'has-badge' : ''}`}
                data-testid="composer-add"
                onClick={toggle}
                aria-label={t('Add')}
                title={t('Add')}
              >
                <Plus size={16} />
                {addBadge && <span className="add-badge" aria-hidden />}
              </button>
            )}
          />
          <Menu
            label={t('Permission mode')}
            placement="top"
            width={300}
            items={p.modes.map((m) => ({ id: m, label: MODE_LABEL[m] ?? m, description: MODE_HINT[m], icon: <span className={`mode-ic ${m}`}>{MODE_ICON[m]}</span>, checked: m === mode }))}
            onSelect={p.setMode}
            trigger={({ toggle, ref, ...a }) => (
              <button
                ref={ref}
                {...a}
                className={`chip mode ${mode} ${bar.modeCompact ? 'compact' : ''}`}
                onClick={toggle}
                disabled={p.disabled}
                title={bar.modeCompact ? `${MODE_LABEL[mode] ?? mode} · ${MODE_HINT[mode]}` : MODE_HINT[mode]}
                aria-label={bar.modeCompact ? t('Permission mode: {mode}', { mode: MODE_LABEL[mode] ?? mode }) : undefined}
              >
                {MODE_ICON[mode]}
                {!bar.modeCompact && (MODE_LABEL[mode] ?? mode)}
                {!bar.modeCompact && <ChevronDown size={12} className="faint" />}
              </button>
            )}
          />
          {p.sandbox && sandboxOnBar && (
            <button
              type="button"
              className={`chip sandbox ${p.sandbox.tone} ${bar.modeCompact ? 'compact' : ''}`}
              data-testid="composer-sandbox"
              onClick={p.onSandbox}
              disabled={!p.onSandbox}
              title={t(p.sandbox.title)}
              aria-label={t('Sandbox: {label}', { label: t(p.sandbox.label) })}
            >
              {SANDBOX_ICON[p.sandbox.tone]}
              {!bar.modeCompact && <span>{t(p.sandbox.label)}</span>}
            </button>
          )}
          {p.memory && memoryOnBar && (
            <button
              type="button"
              className={`chip memory ${p.memory.on ? 'on' : 'off'} ${bar.modeCompact ? 'compact' : ''}`}
              data-testid="composer-memory"
              onClick={p.onMemory}
              disabled={!p.onMemory}
              title={p.memory.title}
              aria-label={t('Memory: {label}', { label: p.memory.label })}
            >
              <Brain size={13} />
              {!bar.modeCompact && <span>{p.memory.label}</span>}
              {p.memory.lessonsOff && (
                <span className="chip-lessons-off" data-testid="chip-lessons-off" role="img" aria-label={t('Lessons are off for this chat.')}>
                  <GraduationCap size={12} aria-hidden />
                </span>
              )}
              {!!p.memory.ready && (
                <span className="chip-badge exp-badge" aria-label={t('{n} lessons ready', { n: p.memory.ready })}>
                  {p.memory.ready}
                </span>
              )}
            </button>
          )}
          {p.noRemember && onBar.noRemember && (
            <button
              type="button"
              className={`chip no-remember ${p.noRemember.armed ? 'armed' : ''}`}
              data-testid="no-remember-toggle"
              onClick={p.noRemember.onToggle}
              disabled={p.disabled}
              aria-pressed={p.noRemember.armed}
              aria-label={t('Don’t remember this message')}
              title={noRememberTitle(p.noRemember.armed)}
            >
              <BrainOff size={13} />
            </button>
          )}
          <span className="grow" />
          {p.context && (
            <ContextRing
              context={p.context}
              busy={p.busy}
              onCompact={p.onCompact}
              usage={u}
              onUsage={p.onUsage}
              bare // ui-simple: just the ring; the % and details are in its tooltip
            />
          )}
          <ModelPicker
            items={modelItems}
            levels={effortChip ? levels : []}
            thinking={think}
            defaultLevel={defLevel}
            defaultId={defaultPickId(p.providers, { coding: true })}
            onModel={p.setModel}
            {...(p.setThinking ? { onThinking: p.setThinking } : {})}
            onManage={openConnections}
            onOpenChange={(isOpen) => {
              if (isOpen && (modelGone || modelItems.length === 0)) p.onEnsureModels?.()
            }}
            hint={[chipModel || modelName ? t('Model {model}', { model: chipModel || modelName }) : t('Model'), ...(effortChip ? [`${t('Thinking effort')} · ${shownThink === 'off' ? t('No thinking') : shownThink ? t(THINKING_INFO[shownThink].label) : t('Auto')}`] : [])]}
            trigger={({ open: _open, openView, toggle, ref, ...a }) =>
              openView === 'control' ? (
                <button
                  ref={ref}
                  {...a}
                  className={`chip model ym-pill selecting-effort ${bar.modelName ? '' : 'compact'}`}
                  data-testid="model-chip"
                  onClick={toggle}
                  disabled={p.busy}
                >
                  {bar.modelName ? <span className="ym-pill-select">{t('Select effort')}</span> : <Bot size={14} />}
                  <ChevronDown size={13} className="ym-pill-chev" aria-hidden />
                </button>
              ) : (
                <button
                  ref={ref}
                  {...a}
                  className={`chip model ym-pill ${bar.modelName ? '' : 'compact'}${modelGone ? ' unavailable' : ''}`}
                  data-unavailable={modelGone || undefined}
                  data-testid="model-chip"
                  onClick={toggle}
                  disabled={p.busy}
                  aria-label={bar.modelName ? undefined : `${chipModel || modelName ? t('Model {model}', { model: chipModel || modelName }) : t('Choose model')}${shownThink ? ` · ${t('Thinking effort')} ${t(THINKING_INFO[shownThink].label)}` : ''}`}
                >
                  {bar.modelName && (
                    <span className="chip-model-name" style={bar.modelMax !== null ? { maxWidth: bar.modelMax } : undefined}>
                      {chipShort || t('Choose model')}
                    </span>
                  )}
                  {modelGone && bar.modelName && <span className="chip-gone" data-testid="model-unavailable">{t('unavailable')}</span>}
                  {!bar.modelName && <Bot size={14} />}
                  {effortChip && shownThink && (
                    <span className={`think-tag ${shownThink} ${bar.thinkCompact ? 'compact' : ''}`} data-testid="think-tag">
                      {bar.thinkCompact ? <EffortMeter level={shownThink} /> : shownThink === 'off' ? t('No thinking') : t(THINKING_INFO[shownThink].label)}
                    </span>
                  )}
                  <ChevronDown size={13} className="ym-pill-chev" aria-hidden />
                </button>
              )
            }
          />
          {showDeliver && (
            <span className="deliver" role="group" aria-label={t('Send while the agent works')}>
              <button className="deliver-btn" onClick={() => p.onDeliver!('queue')} title={t('Run after this turn (↵)')}>
                {t('Queue')} {bar.deliverKeys && <Kbd>↵</Kbd>}
              </button>
              <button className="deliver-btn steer" onClick={() => p.onDeliver!('steer')} title={t('Add to the running turn before its next step ({key})', { key: `${modKey()}↵` })}>
                {t('Steer')} {bar.deliverKeys && <Kbd>{`${modKey()}↵`}</Kbd>}
              </button>
            </span>
          )}
          {!fold && sendButton}
        </div>
      </div>
    </div>
  )
})
