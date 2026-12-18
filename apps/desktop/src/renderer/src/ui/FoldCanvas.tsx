import type { AgentClient, ChatItem, ChatState } from '@ode/client'
import { Activity, ChevronDown, Files, Images, LocateFixed, MonitorPlay, PanelRight, Pause, Play, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { getLocale } from '../i18n'
import { type CanvasPage, type StageSignal, canvasTarget, canvasTurns, imageCall } from '../lib/fold-canvas'
import type { FoldSource } from '../lib/fold-sources'
import { maskOutput } from '../lib/mask'
import type { PanelId } from './Panels'
import { LiveCanvas } from './LiveCanvas'
import { previewRoster, type PreviewRun, type PreviewFocus } from '../lib/visual-folds'
import { useSplitChecks } from './SplitChecksContext'
import { FoldDocument } from './FoldDocument'
import { FoldInspector } from './FoldInspector'
import type { FoldSelection } from '../lib/fold-inspector'
import { FoldActivity } from './FoldActivity'
import { ToolImages } from './ToolImages'
import './fold-canvas.css'

type Choice = { member?: FoldSelection; page: CanvasPage; path?: string; call?: string; run?: string }
type StageProps = {
  active: boolean; sid?: string; panel: PanelId | null; setPanel: Dispatch<SetStateAction<PanelId | null>>
  items: ChatItem[]; files: FoldSource[]; width: number; blocked: boolean
}
const AUTO = 'agent.fold.autoCanvas'

export function useFoldStage({ active, sid, panel, setPanel, items, files, width, blocked }: StageProps) {
  const [signal, setSignal] = useState<StageSignal>()
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO) !== 'off')
  const [choice, setChoice] = useState<Choice>()
  const [follow, setFollow] = useState(true)
  const seen = useRef<number>(-1)
  const dismissed = useRef<number | undefined>(undefined)
  const automatic = useRef<number | undefined>(undefined)
  const live = active && signal?.sid === sid ? signal : undefined
  const previous = useRef(panel)
  useLayoutEffect(() => {
    setSignal(undefined)
    setChoice(undefined)
    seen.current = -1
    dismissed.current = undefined
    automatic.current = undefined
    setFollow(true)
    setPanel(p => p === 'canvas' ? null : p)
  }, [sid, active, setPanel])
  useLayoutEffect(() => {
    if (previous.current === 'canvas' && panel !== 'canvas') {
      // Retiring the previous turn is different from explicitly dismissing this one.
      dismissed.current = automatic.current !== undefined && automatic.current !== live?.turn ? undefined : live?.turn
      automatic.current = undefined
      setChoice(undefined)
      setFollow(true)
    }
    previous.current = panel
  }, [panel, live?.turn])
  // Only a sheet opened by the app retires on the next plain request.
  useLayoutEffect(() => {
    if (live && automatic.current !== undefined && live.turn !== automatic.current && !live.delivery) {
      setChoice(undefined)
      setPanel(p => p === 'canvas' ? null : p)
    }
  }, [live, setPanel])
  const delivery = live?.delivery
  useEffect(() => {
    if (!delivery || delivery.seq <= seen.current) return
    seen.current = delivery.seq
    // Consume each delivery just once. Closing a panel or resizing later must
    // not pop an old file back into view or interrupt a manual selection.
    if (!active || blocked || (panel && panel !== 'canvas')) return
    if (!panel && (!auto || width < 1100 || dismissed.current === live?.turn)) return
    if (panel === 'canvas' && !follow) return
    const call = items.findLast(it => it.kind === 'tool' && it.id === delivery.id)
    const target = call?.kind === 'tool' && canvasTarget(call, files)
    if (!target) return
    if (!panel || automatic.current !== undefined) automatic.current = live?.turn
    setChoice({ page: target.page, path: target.file?.path, call: delivery.id })
    setPanel(p => p ?? 'canvas')
  }, [active, auto, blocked, delivery, files, follow, items, live?.turn, panel, setPanel, width])
  const inspect = useCallback((member: FoldSelection) => {
    automatic.current = undefined
    setChoice({ page: 'activity', member })
    setFollow(false)
    setPanel('canvas')
  }, [setPanel])
  const show = () => {
    automatic.current = undefined
    setChoice({ page: 'activity' })
    setFollow(true)
    setPanel('canvas')
  }
  return {
    setSignal, done: live?.done, show, inspect,
    showLive: () => {
      automatic.current = undefined
      setChoice({ page: 'live' })
      setFollow(false)
      setPanel('canvas')
    },
    toggle: () => panel === 'canvas' ? setPanel(null) : show(),
    controls: {
      choice, follow, auto, setFollow: (on: boolean) => { automatic.current = undefined; setFollow(on) },
      setAuto: (enabled: boolean) => { localStorage.setItem(AUTO, enabled ? 'on' : 'off'); setAuto(enabled) },
      choose: (next: Choice) => { automatic.current = undefined; setFollow(false); setChoice(next) },
    },
  }
}

export function CanvasToggle({ open, busy, toggle }: { open: boolean; busy: boolean; toggle(): void }) {
  const zh = getLocale() === 'zh-CN'
  const label = zh ? '工作画布' : 'Work canvas'
  return <button type="button" className="icon-btn fold-canvas-toggle" aria-pressed={open} aria-label={label}
    data-busy={busy} title={label} onClick={toggle}><PanelRight size={16} /></button>
}

export function FoldTurnControl({ client, sid, control }: {
  client: AgentClient; sid: string; control: NonNullable<ChatState['turnControl']>
}) {
  const zh = getLocale() === 'zh-CN'
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const paused = control.state === 'paused'
  const asking = control.state === 'requested'
  const hint = asking ? (zh ? '当前步骤结束后暂停' : 'Pausing after this step')
    : paused ? (zh ? '主任务已暂停' : 'Main task paused') : ''
  const title = asking ? (zh ? '撤销暂停' : 'Cancel pause') : paused ? (zh ? '继续执行' : 'Resume')
    : (zh ? '在下一次主模型调用前暂停，当前工具和子任务会继续' : 'Pause before the next main model step. Current tools and helpers keep running.')
  const Icon = asking ? Undo2 : paused ? Play : Pause
  const change = async () => {
    if (pending) return
    setPending(true)
    setFailed(false)
    try { await client.controlTurn(sid, control.id, asking || paused ? 'resume' : 'pause') }
    catch { setFailed(true) }
    finally { setPending(false) }
  }
  return <div className="fc-transport">
    {failed && <small role="alert">{zh ? '操作失败，请重试' : 'Could not update. Try again.'}</small>}
    <span role="status">{hint}</span>
    <button type="button" className="fc-control" data-state={control.state} disabled={pending} onClick={() => void change()} title={title}>
      <Icon size={13} />{asking || paused ? title : (zh ? '暂停主任务' : 'Pause main task')}
    </button>
  </div>
}

type Props = {
  client: AgentClient; sid: string; rows: import('../lib/agents').AgentRow[]; cwd: string; items: ChatItem[]; files: FoldSource[]
  controls: ReturnType<typeof useFoldStage>['controls']
  preview?: Omit<Parameters<typeof LiveCanvas>[0], 'sid' | 'client'> & {
    run?: PreviewRun; focus?: PreviewFocus; change?(value?: PreviewFocus): void
  }
  onOpen(path: string): void; onAgent(id: string): void
}
function ProjectViews({ client, sid, items, preview }: Pick<Props, 'client' | 'sid' | 'items'> & { preview: NonNullable<Props['preview']> }) {
  const checks = useSplitChecks()
  const { run, focus, change, ...props } = preview
  const roster = change && previewRoster(items, checks?.checks ?? [], getLocale() === 'zh-CN', focus, run)
  return <LiveCanvas client={client} sid={sid} {...props} leaves={roster?.leaves}
    source={focus?.source} visualEntry={roster?.visualEntry} suggestedStack={roster?.suggestedStack}
    onSource={change ? source => change(source && roster?.team ? { team: roster.team, source } : undefined) : undefined} />
}
export function FoldCanvas({ client, sid, rows, cwd, items, files, controls, onOpen, onAgent, preview }: Props) {
  const zh = getLocale() === 'zh-CN'
  const { choice, follow, choose, setFollow, auto, setAuto } = controls
  const turns = useMemo(() => canvasTurns(items), [items])
  const shots = useMemo(() => turns.flatMap(t => t.calls.filter(imageCall)).reverse(), [turns])
  if (choice?.member) {
    const member = choice.member
    const parent = turns.find(t => t.calls.some(c => c.id === member.team))
    return <FoldInspector client={client} sid={sid} rows={rows} items={items} member={member} onAgent={onAgent}
      onBack={() => choose({ page: 'activity', run: parent?.id })} />
  }
  const run = follow ? turns.at(-1) : turns.find(t => t.id === choice?.run) ?? turns.at(-1)
  const file = files.find(f => f.path === choice?.path) ?? files[0]
  const shot = shots.find(t => t.id === choice?.call) ?? shots[0]
  const page: CanvasPage = choice?.page === 'live' && preview ? 'live' : choice?.page === 'files' && file ? 'files' : choice?.page === 'images' && shot ? 'images' : 'activity'
  const tabs = [
    { key: 'activity', label: zh ? '执行' : 'Activity', number: run?.calls.length ?? 0, Icon: Activity },
    { key: 'files', label: zh ? '文件' : 'Files', number: files.length, Icon: Files },
    { key: 'images', label: zh ? '画面' : 'Images', number: shots.length, Icon: Images },
  ] as const
  const tracking = zh ? '跟随最新结果' : 'Follow latest results'
  return <section className="fold-canvas" aria-label={zh ? '工作画布' : 'Work canvas'}>
    <nav className="fc-tabs">
      {tabs.map(({ key, label, number, Icon }) => (number || key === 'activity') ? (
        <button type="button" key={key} className="fc-tab" data-page={key} aria-pressed={page === key}
          onClick={() => choose({ page: key, path: file?.path, call: shot?.id, run: run?.id })}>
          <Icon size={15} aria-hidden />{label} <small>{number}</small>
        </button>
      ) : null)}
      {preview && <button type="button" className="fc-tab" data-page="live" aria-pressed={page === 'live'}
        onClick={() => choose({ page: 'live' })}><MonitorPlay size={15} aria-hidden />{zh ? '实况' : 'Live'}</button>}
      {page !== 'live' && <button type="button" className="fc-follow" aria-pressed={follow} title={tracking} aria-label={tracking}
        onClick={() => setFollow(!follow)}><LocateFixed size={16} /></button>}
    </nav>
    {page === 'live' && preview && <ProjectViews client={client} sid={sid} items={items} preview={preview} />}
    {page === 'activity' && <>
      {turns.length > 1 && <label className="fc-select">
        <select aria-label={zh ? '选择任务' : 'Select turn'} value={run?.id} onChange={e => choose({ page, run: e.target.value })}>
          {turns.slice().reverse().map((turn, idx) => <option value={turn.id} key={turn.id}>
            {idx === 0 ? (zh ? '本轮' : 'Latest') : '#' + (turns.length - idx)} · {maskOutput(turn.label).slice(0, 60) || (zh ? '自动继续' : 'Continuation')}
          </option>)}
        </select><ChevronDown size={14} />
      </label>}
      <FoldActivity key={run?.id} calls={run?.calls ?? []} files={files} follow={follow}
        onFile={path => choose({ page: 'files', path })} onImages={call => choose({ page: 'images', call })} onAgent={onAgent} />
    </>}
    {page === 'files' && file && <FoldDocument key={file.path} client={client} cwd={cwd} path={file.path}
      revision={file.toolId} onOpen={() => onOpen(file.path)} selector={
      <label className="fc-select">
        <select className="fc-file-select" aria-label={zh ? '选择文件' : 'Select file'} value={file.path}
          onChange={e => choose({ page, path: e.target.value })}>
          {files.map(s => <option value={s.path} key={s.path}>
            {s.action === 'edit' ? (zh ? '已写入' : 'Written') : (zh ? '已读取' : 'Read')} · {s.path}
          </option>)}
        </select><ChevronDown size={14} />
      </label>
    } />}
    {page === 'images' && shot && <>
      <label className="fc-select">
        <select aria-label={zh ? '选择工具画面' : 'Choose capture'} value={shot.id} onChange={e => choose({ page, call: e.target.value })}>
          {shots.map((s, i) => <option key={s.id} value={s.id}>#{shots.length - i} · {maskOutput(s.name)}</option>)}
        </select><ChevronDown size={14} />
      </label>
      <div className="fc-shots"><ToolImages key={shot.id} t={shot} /></div>
    </>}
    {page !== 'live' && <footer className="fc-foot">
      <label><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />
        {zh ? '写入文件或返回图片时自动展开' : 'Open on file writes or images'}</label>
    </footer>}
  </section>
}
