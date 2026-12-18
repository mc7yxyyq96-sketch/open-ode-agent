import type { AgentClient } from '@ode/client'
import type { LiveAction, LiveFramework, LiveSource, LiveStack, LiveTarget, LiveView, VisualSpec } from '@ode/core'
import {
  ArrowUpRight, ChevronDown, CircleAlert, Columns2, Keyboard, Layers, LockKeyhole, Monitor, ScanLine,
  MousePointerSquareDashed, Pause, Play, RefreshCw, Server, Smartphone, Square, X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLocale } from '../i18n/react'
import { errorCode, livePoint, screens, sourceKey, startPreview, targetBox, type PreviewSource } from '../lib/live-canvas'
import { maskText } from '../lib/mask'
import { frameworkChoice, frameworkFiles, frameworkName, sameStack } from '../lib/visual-stack'
import { FoldSprite } from './FoldSprite'
import { LiveLeaves, ViewOrigin, liveTiles, type LiveLeaf, type Thumbnail } from './LiveLeaves'
import { useLiveTrace } from './LiveTrace'
import { LiveStackPanel, type Launch } from './LiveStackPanel'
import './live-canvas.css'

export type { LiveLeaf } from './LiveLeaves'

type Props = {
  client: AgentClient
  sid: string
  entry?: string
  busy: boolean
  stackEnabled?: boolean
  savedStack?: LiveStack
  suggestedStack?: LiveStack
  onEntry(value: string, framework?: LiveStack): void
  leaves?: LiveLeaf[]
  source?: LiveSource
  visualEntry?: string
  onSource?(source?: LiveSource): void
  onDevelop?(view: LiveView, spec?: VisualSpec): void
  onDraft(view: LiveView, target: LiveTarget, note: string, spec?: VisualSpec): void
}
type Screen = keyof typeof screens
type Mark = { view: LiveView; target: LiveTarget }
type Action = LiveAction | 'refresh'
const messages: Record<string, [string, string]> = {
  live_changed: ['项目已更新。服务已停止，请重新核对启动文件。', 'Source changed. Services stopped. Review launch files again.'],
  live_stack: ['启动失败。请核对入口和权限，确认本机已安装项目依赖。FastAPI 需要 Python 环境中的 fastapi 和 uvicorn。', 'Check entries, permissions and installed project dependencies. FastAPI requires fastapi and uvicorn in Python.'],
  live_denied: ['当前会话无权读取这些项目文件。', 'This session cannot read these project files.'],
  live_invalid: ['入口或操作无效。请检查文件路径。', 'Invalid entry or action. Check the file path.'],
  live_stale: ['文件已更新，刚才的操作没有执行。请重新操作。', 'Source changed. Please repeat the action.'],
  live_busy: ['预览正在处理其他操作，请稍后再试。', 'Preview is busy. Retry in a moment.'],
  live_source: ['这个折页的工作区尚未就绪或已移除。', 'This fold’s workspace is not ready or was removed.'],
  live_closed: ['预览已过期，请重新运行。', 'Preview expired. Start it again.'],
  live_limit: ['请先停止其他窗口的预览。', 'Stop another preview before opening this one.'],
  live_project: ['请检查项目入口、依赖和本地资源。', 'Check the entry, dependencies and local assets.'],
  live_browser: ['无法运行预览。请检查 Chrome 或 Chromium 是否可用。', 'Preview unavailable. Check Chrome or Chromium.'],
  live_miss: ['未选中可见元素，请重新点选。', 'No visible element found. Pick again.'],
  network: ['无法连接本地服务，请稍后重试。', 'Local service unavailable. Try again.'],
}
const label = (code: string, zh: boolean) => (Object.hasOwn(messages, code) ? messages[code] : messages.network)[zh ? 0 : 1]
const picture = (view: LiveView) => 'data:image/jpeg;base64,' + view.jpeg
const navKeys = ['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const

function Control({ id, title, onClick, children, disabled, pressed }: {
  id: string; title: string; onClick(): void; children: ReactNode; disabled?: boolean; pressed?: boolean
}) {
  return <button type="button" aria-label={title} title={title} onClick={onClick} disabled={disabled}
    aria-pressed={pressed} data-testid={'live-' + id}>{children}</button>
}

function Devices({ screen, set, zh, disabled }: { screen: Screen; set(next: Screen): void; zh: boolean; disabled?: boolean }) {
  return <div className="lv-devices" role="group" aria-label={zh ? '预览尺寸' : 'Preview size'}>
    {(['desktop', 'mobile'] as const).map(key => {
      const Icon = key === 'desktop' ? Monitor : Smartphone
      const name = key === 'desktop' ? zh ? '桌面' : 'Desktop' : zh ? '手机' : 'Mobile'
      return <Control key={key} id={key} disabled={disabled} pressed={screen === key}
        onClick={() => set(key)} title={name + ' · ' + screens[key].width + ' × ' + screens[key].height}>
        <Icon size={15} aria-hidden />
      </Control>
    })}
  </div>
}

export function LiveCanvas(props: Props) {
  return <Session key={props.sid} {...props} />
}

function Session(props: Props) {
  const { client, sid, onEntry, entry, visualEntry, leaves = [] } = props
  const zh = useLocale().locale === 'zh-CN'
  const [paths, setPaths] = useState<string[]>()
  const [options, setOptions] = useState<LiveFramework[]>([])
  const [framework, selectFramework] = useState<LiveStack | undefined>(props.savedStack)
  const [value, setValue] = useState(entry ?? visualEntry ?? '')
  const [manual, setManual] = useState(false)
  const [revision, refresh] = useState(0)
  const [run, open] = useState(entry && (props.savedStack || /\.html?$/i.test(entry)) ? entry : undefined)
  const [program, setProgram] = useState(props.savedStack)
  const [screen, setScreen] = useState<Screen>('desktop')
  const [error, fail] = useState('')
  const active = useRef(entry ?? visualEntry)
  const [local, setLocal] = useState(props.source)
  const source = props.onSource ? props.source : local
  const owner = sourceKey(source)
  const grid = liveTiles(leaves, source, zh)
  const member = leaves.find(leaf => 'taskId' in leaf.source)?.source
  const team = member && 'taskId' in member ? member.toolCallId : leaves[0] && sourceKey(leaves[0].source)
  const [join, consent] = useState<string>()
  const [frames, setFrames] = useState<Record<string, Thumbnail | undefined>>({})
  const publish = useCallback((key: string, frame?: Thumbnail) => {
    setFrames(prev => prev[key] === frame ? prev : { ...prev, [key]: frame })
  }, [])
  const group = !!source || (!!team && join === team) || (!!run && run === visualEntry)
  const hasPeers = leaves.length > 0 || !!source
  const choose = (next?: LiveSource) => {
    consent(team)
    if (sourceKey(next) === owner) return
    fail('')
    setPaths(undefined)
    if (props.onSource) props.onSource(next)
    else setLocal(next)
  }
  useEffect(() => {
    const ctl = new AbortController()
    client.livePreview(sid, { kind: 'list', ...(source ? { source } : {}) }, ctl.signal).then(result => {
      if (ctl.signal.aborted) return
      if (result.kind !== 'list' || sourceKey(result.source) !== owner) throw { code: 'live_source' }
      setPaths(result.entries)
      const found = props.stackEnabled && Array.isArray(result.frameworks) ? result.frameworks.filter(frameworkChoice) : []
      setOptions(found)
      const suggested = source && props.suggestedStack
      const prior = suggested ? undefined : active.current
      const preferred = suggested || framework
      const match = found.find(item => sameStack(item.stack, preferred)) ??
        found.find(item => !prior || item.entry === prior)
      selectFramework(match?.stack)
      setValue(prior || result.entries[0] || '')
      setManual(!match && (!result.entries.length || !!prior && !result.entries.includes(prior)))
    }).catch(e => {
      if (!ctl.signal.aborted) { setPaths([]); setOptions([]); selectFramework(undefined); setManual(true); fail(errorCode(e)) }
    })
    return () => ctl.abort()
  }, [client, sid, revision, owner, props.stackEnabled])

  const stop = (code = '') => {
    active.current = run
    consent(undefined)
    setFrames({})
    open(undefined)
    onEntry('')
    fail(code)
  }
  const selector = hasPeers && (!run || group)
    ? <LiveLeaves grid={grid} frames={frames} zh={zh} choose={choose} expanded={!!run} gated={!!program} /> : null
  if (!grid.current) return <>
    {selector}
    <section className="lv-canvas ll-unavailable" data-testid="live-canvas" data-state="error">
      <p role="alert">{label('live_source', zh)}</p>
      <button type="button" className="lv-primary" onClick={() => choose()}>{zh ? '回到工作区' : 'Return to workspace'}</button>
    </section>
  </>
  if (run) return <>
    {selector}
    {hasPeers && !group && <button type="button" className="ll-enable" data-testid="live-gallery"
      onClick={() => consent(team)}><Layers size={14} aria-hidden />
      {zh ? '运行折页独立预览' : 'Run fold previews'} · {leaves.length}
    </button>}
    {(group ? grid.tiles : [grid.current]).map(tile => <Channel key={sourceKey(tile.source) + (program && !props.stackEnabled ? ':locked' : '')}
      {...props} source={tile.source} tile={tile} entry={run} zh={zh} focus={grid.current === tile}
      initial={screen} program={program} grouped={group && hasPeers} publish={publish} stop={stop} />)}
  </>

  const selected = manual ? undefined : options.find(item => sameStack(item.stack, framework))
  const path = selected?.entry ?? value.trim()
  const valid = selected ? !!props.stackEnabled : path.length <= 512 && /\.html?$/i.test(path)
  const title = zh ? '项目入口' : 'Project entry'
  return <>{selector}<section className="lv-canvas lv-idle" data-testid="live-canvas" data-state={error ? 'error' : 'idle'}>
    <div className="lv-start">
      <div className="lv-emblem"><FoldSprite size={80} color="green" /></div>
      <h2>{source ? zh ? '运行折页预览' : 'Run fold previews' : zh ? '让界面跑起来' : 'Run your interface'}</h2>
      <p>{selected ? zh ? '已识别项目。先核对文件，再允许当前版本启动。'
        : 'Project detected. Review the files before launching this version.'
        : hasPeers ? zh ? '工作区和各折页将分别运行同一入口。点选缩略图即可切换。'
        : 'Run the same page separately in your workspace and folds. Select a thumbnail to switch.'
        : zh ? '打开本地页面，点选想改的地方。项目文件更新后，画面会自动刷新。'
          : 'Open a local page and select what to change. The preview refreshes as source files change.'}</p>
      <div className="lv-fields">
        <div className="lv-row">
          <strong>{title}</strong>
          <Control id="list" title={zh ? '重新查找入口' : 'Rescan entries'} onClick={() => {
            active.current = undefined; fail(''); setPaths(undefined); refresh(n => n + 1)
          }} disabled={!paths}><RefreshCw size={14} aria-hidden /></Control>
        </div>
        {manual ? <input data-testid="live-entry-path" aria-label={title} value={value} maxLength={512}
          placeholder="dist/index.html" spellCheck={false} onChange={e => setValue(e.target.value)} />
          : <div className="lv-select"><select data-testid="live-entry" aria-label={title}
            value={selected ? 'project:' + options.indexOf(selected) : value} disabled={!paths}
            onChange={e => {
              const option = e.target.value
              const next = option.startsWith('project:') ? options[Number(option.slice(8))] : undefined
              selectFramework(next?.stack)
              setValue(next?.entry ?? option)
            }}>
            {!paths && <option value="">{zh ? '正在查找…' : 'Looking for pages…'}</option>}
            {!!options.length && <optgroup label={zh ? '已识别的项目' : 'Detected projects'}>
              {options.map(({ stack }, i) => {
                const name = frameworkName(stack)
                const sameKind = options.some((o, k) => i !== k && frameworkName(o.stack) === name)
                return <option key={i} value={'project:' + i}>
                  {name}{sameKind && ' · ' + maskText(frameworkFiles(stack).join(' / '))}
                </option>
              })}
            </optgroup>}
            {paths?.map(p => <option key={p} value={p}>{options.length ? zh ? '离线 · ' : 'Offline · ' : ''}{maskText(p)}</option>)}
          </select><ChevronDown size={15} aria-hidden /></div>}
        {selected && <div className="lv-detected" data-testid="live-detected">
          {selected.stack.frontend && <><span>{zh ? '前端' : 'Web'}</span><code>{maskText(selected.stack.frontend)}</code></>}
          {selected.stack.backend && <><span>{zh ? '后端' : 'API'}</span>
            <code>{maskText(selected.stack.backend)} · {maskText(selected.stack.app!)}</code></>}
        </div>}
        <div className="lv-row">
          {paths?.length || options.length ? <button className="lv-custom" type="button" data-testid="live-manual" onClick={() => {
            setManual(!manual)
            if (manual && !paths?.includes(value)) { setValue(paths?.[0] ?? ''); selectFramework(options[0]?.stack) }
            else if (!manual && selected) setValue(paths?.[0] ?? '')
          }}>{manual ? zh ? '从列表选择' : 'Choose from list' : zh ? '输入 HTML 路径' : 'Enter HTML path'}</button>
            : <span>{paths ? zh ? '输入 HTML 相对路径' : 'Enter relative HTML path' : ''}</span>}
          <Devices screen={screen} set={setScreen} zh={zh} />
        </div>
        {error && <p role="alert" data-testid="live-error" className="lv-danger">{label(error, zh)}</p>}
        <button className="lv-primary" type="button" data-testid="live-run" disabled={!paths || !valid}
          onClick={() => { active.current = path; setProgram(selected?.stack); consent(team); fail(''); open(path) }}>
          {selected ? <><Server size={15} aria-hidden />{zh ? '核对启动文件' : 'Review launch files'}</>
            : <><Play size={15} fill="currentColor" aria-hidden />{zh ? '运行预览' : 'Run preview'}</>}
        </button>
      </div>
      <small><LockKeyhole size={13} aria-hidden />{selected
        ? zh ? '仅使用已装依赖，按折页分别授权' : 'Installed dependencies only. Approve each Fold separately.'
        : zh ? '将在独立浏览器中离线执行本地脚本' : 'Local scripts run offline in a separate browser'}</small>
    </div>
  </section></>
}

type ChannelProps = Props & {
  program?: LiveStack
  entry: string; initial: Screen; zh: boolean; focus: boolean; grouped: boolean
  tile: ReturnType<typeof liveTiles>['tiles'][number]; stop(code?: string): void
  publish(key: string, frame?: Thumbnail): void
}

// Each tile owns its browser, dimensions, input state and replay. Promoting a
// thumbnail changes focus only; it never copies state to another browser.
function Channel(props: ChannelProps) {
  const { initial, zh, source, tile, stop, publish, grouped, focus, program } = props
  const [screen, setScreen] = useState(initial)
  const [launch, authorize] = useState<Launch>()
  const [failure, fail] = useState<{ code: string; status?: string }>()
  const key = sourceKey(source)
  const code = failure?.status === tile.status ? failure?.code : undefined
  useEffect(() => {
    publish(key, code ? { failed: code } : undefined)
    return () => publish(key)
  }, [key, screen, code, publish, launch])
  // A newly announced worktree or its first HTML entry can lag the event
  // stream. Retry only short-lived source failures, never rejected access.
  const attempts = useRef(0)
  useEffect(() => {
    if ((code !== 'live_source' && code !== 'live_project') || tile.status !== 'running' || attempts.current >= 3) return
    const timer = setTimeout(() => {
      attempts.current++
      fail(undefined)
    }, 850 * (attempts.current + 1))
    return () => clearTimeout(timer)
  }, [code, tile.status])
  if (code) {
    if (!focus) return null
    return <section className="lv-canvas ll-unavailable" data-testid="live-canvas" data-state="error">
      <p role="alert" data-testid="live-error">{label(code, zh)}</p>
      <div className="lv-row">
        <button type="button" className="lv-primary" data-testid="live-retry" onClick={() => fail(undefined)}>
          <RefreshCw size={14} />{zh ? '重新运行' : 'Try again'}</button>
        <button type="button" data-testid="live-stop" onClick={() => stop()}>{zh ? '更换入口' : 'Change entry'}</button>
      </div>
    </section>
  }
  if (program && (!launch || !props.stackEnabled)) {
    if (!focus) return null
    return <section className="lv-canvas lv-idle" data-testid="live-canvas" data-state="approval">
      <div className="lv-start">
        <div className="lv-emblem"><FoldSprite size={63} color="green" /></div>
        <h2>{maskText(tile.title)}</h2>
        <Devices screen={screen} set={setScreen} zh={zh} />
        {props.stackEnabled ? <LiveStackPanel detected={program} {...props} onStart={authorize} cancel={() => stop()} />
          : <><p role="alert">{label('live_denied', zh)}</p>
            <button type="button" onClick={() => stop()}>{zh ? '返回' : 'Back'}</button></>}
      </div>
    </section>
  }
  return <Player key={screen + (launch?.approvedDigest ?? '')} {...props} screen={screen}
    launch={launch} authorize={authorize} setScreen={next => { if (next !== screen) { authorize(undefined); setScreen(next) } }}
    failed={why => { authorize(undefined); if (grouped) fail({ code: why, status: tile.status }); else stop(why) }} />
}

function Player({ client, sid, entry, onEntry, busy, onDraft, screen, setScreen, zh, stop, source, focus, publish,
  grouped, failed, tile, onDevelop, stackEnabled, launch, authorize }: ChannelProps & {
    launch?: Launch; authorize(value?: Launch): void
    screen: Screen; setScreen(s: Screen): void; failed(code: string): void
  }) {
  const [view, display] = useState<LiveView>()
  const [configuring, configure] = useState(false)
  const [previous, setPrevious] = useState<LiveView>()
  const [paused, pause] = useState(false)
  const [picking, pick] = useState(false)
  const [compare, compareTo] = useState(false)
  const [range, slide] = useState(50)
  const [notice, notify] = useState('')
  const [typing, type] = useState(false)
  const [input, write] = useState('')
  const [selected, select] = useState<Mark>()
  const [note, edit] = useState('')
  const [located, match] = useState<'waiting' | 'found' | 'missing'>()
  const anchor = useRef<Mark | undefined>(undefined)
  const surface = useRef<HTMLDivElement>(null)
  const stream = useRef<ReturnType<typeof startPreview> | undefined>(undefined)
  const latest = useRef<LiveView | undefined>(undefined)
  const owner = sourceKey(source)
  const previewed = useRef(0)
  const send = (action: Action, digest = view?.digest, via: PreviewSource = 'page') => {
    if (!digest) return
    stream.current?.send(action === 'refresh' ? { digest, refresh: true, source: via } : { digest, action, source: via })
  }
  const trace = useLiveTrace({ view, send: (action, digest) => send(action, digest, 'trace'),
    busy, paused: paused || compare || !!selected || picking || typing })
  const clearTools = (keepNote: boolean) => {
    pick(keepNote); type(false); write(''); select(undefined); compareTo(false)
    if (!keepNote) edit('')
  }
  const reset = () => { clearTools(false); notify('') }
  const receive = (next: LiveView, action?: Action, via?: PreviewSource) => {
    const before = latest.current
    latest.current = next
    if (!before && !source) {
      if (next.stack?.framework) onEntry(entry, next.stack)
      else onEntry(entry)
    }
    if (grouped && (!before || before.digest !== next.digest || before.revision !== next.revision ||
        Date.now() - previewed.current >= 700)) {
      previewed.current = Date.now()
      publish(owner, { jpeg: next.jpeg, digest: next.digest, entry, revision: next.revision })
    }
    if (before && before.digest !== next.digest) {
      const prior = anchor.current
      setPrevious(prior?.view ?? before)
      const keepNote = !!note.trim()
      clearTools(keepNote)
      notify(code => code === 'live_stale' ? code : '')
      match(undefined)
      if (prior && !trace.locked && !keepNote) {
        match('waiting')
        send({ kind: 'locate', selector: prior.target.selector }, next.digest, 'anchor')
      }
    }
    if (action && action !== 'refresh' && action.kind === 'pick' && via === 'page' && picking && !trace.capture) {
      if (next.target) {
        pick(false)
        select({ view: next, target: next.target })
        notify('')
      } else notify('live_miss')
    }
    if (action && action !== 'refresh' && action.kind === 'locate' && via === 'anchor' && action.selector === anchor.current?.target.selector)
      match(next.target ? 'found' : 'missing')
    display(next)
    trace.onView(next, via === 'anchor' ? undefined : action)
  }
  const handlers = useRef({ receive, failed, focus })
  handlers.current = { receive, failed, focus }
  useEffect(() => {
    const session = startPreview(client, sid, entry, screens[screen], {
      view: (v, action, source) => handlers.current.receive(v, action, source),
      notice: notify, failed: code => handlers.current.failed(code),
    }, source, () => !handlers.current.focus, launch)
    stream.current = session
    return () => { session.dispose(); stream.current = undefined }
  }, [client, sid, entry, screen, owner, launch])
  useEffect(() => { stream.current?.pause(paused || compare) }, [paused, compare])
  useEffect(() => {
    // A previously solo page can still be paused when peers first join.
    const prior = latest.current
    if (grouped && prior) publish(owner, { jpeg: prior.jpeg, digest: prior.digest, entry, revision: prior.revision })
  }, [grouped, owner, publish, entry])
  const canInteract = !!view && !paused && !compare && !selected && !trace.locked
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = e => {
    if (!canInteract || !view || e.ctrlKey || !e.deltaY || !surface.current) return
    const box = surface.current.getBoundingClientRect()
    const point = livePoint(view, box, e.clientX, e.clientY)
    if (!point) return
    e.preventDefault()
    const units = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.height : view.height / box.height
    const deltaY = Math.max(-4000, Math.min(4000, Math.round(e.deltaY * units)))
    if (deltaY) send({ kind: 'scroll', ...point, deltaY })
  }
  const ready = !!view
  useEffect(() => {
    const element = surface.current
    if (!element || !focus) return
    const onWheel = (event: WheelEvent) => wheel.current(event)
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [ready, focus])
  if (!focus) return null

  const keydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (picking || typing || selected || compare)) {
      e.preventDefault(); e.stopPropagation(); reset(); return
    }
    if (e.target !== surface.current || !canInteract || picking || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
    const key = navKeys.find(k => k === e.key)
    // Tab must continue to move focus through the desktop controls.
    if (key === 'Tab' || (!key && e.key.length !== 1)) return
    e.preventDefault()
    e.stopPropagation()
    if (key) send({ kind: 'key', key })
    else send({ kind: 'type', text: e.key })
  }
  const title = zh ? '点选修改' : 'Pick to edit'
  const target = selected?.target
  const image = selected?.view ?? view
  const update = zh ? '刷新页面' : 'Reload page'
  const halt = paused ? zh ? '继续画面' : 'Resume preview' : zh ? '暂停画面' : 'Pause preview'
  const pair = zh ? '前后对比' : 'Compare'
  const submit = () => {
    if (!input || !canInteract) return
    send({ kind: 'type', text: input }); type(false); write(''); surface.current?.focus()
  }
  return <section className="lv-canvas" data-testid="live-canvas" data-state={!view ? 'opening' : paused ? 'paused' : 'running'}
    aria-label={zh ? '运行预览' : 'Live preview'} onKeyDown={keydown} data-digest={view?.digest}>
    {source && view && <ViewOrigin tile={tile} view={view} zh={zh} />}
    <header className="lv-row lv-header">
      <div className="lv-path" title={maskText(entry)}>
        <i className="lv-light" data-on={!!view && !paused && !compare} />
        <bdi>{maskText(entry)}</bdi>
      </div>
      {(stackEnabled || launch) && <Control id="stack" title={launch?.stack.framework ? zh ? '停止当前版本的服务' : 'Stop services for this version'
        : launch ? zh ? '停止服务并返回离线页面' : 'Stop services and return offline'
        : zh ? '启动前后端' : 'Start frontend and backend'} disabled={!view || trace.locked}
        pressed={!!launch || configuring} onClick={() => {
          reset()
          if (launch) authorize(undefined)
          else configure(!configuring)
        }}><Server size={14} aria-hidden /></Control>}
      <Devices screen={screen} set={setScreen} zh={zh} disabled={!view || trace.locked || configuring} />
      <Control id="refresh" title={update} disabled={!view || trace.locked} onClick={() => {
        reset(); pause(false); stream.current?.pause(false); send('refresh')
      }}><RefreshCw size={15} aria-hidden /></Control>
      <Control id="pause" title={halt} disabled={!view || trace.locked || compare} onClick={() => { reset(); pause(!paused) }}>
        {paused ? <Play size={15} aria-hidden /> : <Pause size={15} aria-hidden />}
      </Control>
      <Control id="stop" title={zh ? '停止预览' : 'Stop preview'} onClick={() => stop()}><Square size={13} aria-hidden /></Control>
    </header>

    {configuring && stackEnabled && view && <LiveStackPanel key={view.digest} {...{ client, sid, entry, source, zh }}
      onStart={authorize} cancel={() => configure(false)} />}
    <div className="lv-stage">
      {!image ? <div role="status" className="lv-loading">
        <FoldSprite size={58} active />
        {launch?.stack.framework && launch.stack.frontend
          ? zh ? '正在构建并启动 ' + frameworkName(launch.stack) + '…' : 'Building and starting ' + frameworkName(launch.stack) + '…'
          : zh ? '正在打开项目…' : 'Opening project…'}
        {launch?.stack.framework === 'next' && <small>{zh ? '首次构建可能需要 90 秒' : 'The first build may take 90 seconds'}</small>}
      </div> :
        <div ref={surface} className="lv-frame" tabIndex={canInteract ? 0 : -1} role="application"
          aria-label={zh ? '项目预览，点击后可输入' : 'Interactive preview. Click to type.'}
          data-pick={picking || trace.capture} data-control={canInteract} style={{ width: 'min(100%, calc(100cqh * ' + image.width / image.height + '))',
            aspectRatio: image.width + '/' + image.height }}>
          <img src={picture(image)} data-testid="live-view" draggable={false} alt={maskText(image.title || entry)}
            onClick={e => {
              if (!view || !canInteract) return
              const point = livePoint(view, e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)
              if (!point) return
              surface.current?.focus({ preventScroll: true })
              notify('')
              send({ kind: picking || trace.capture ? 'pick' : 'click', ...point }, view.digest, trace.capture ? 'trace' : 'page')
            }} />
          {target && <div className="lv-mark" style={targetBox(image, target)} aria-hidden />}
          {previous && compare && <>
            <img src={picture(previous)} className="lv-before" alt={zh ? '修改前' : 'Before'}
              draggable={false} style={{ clipPath: 'inset(0 ' + (100 - range) + '% 0 0)' }} />
            <span className="lv-seam" style={{ left: range + '%' }} />
            <input type="range" data-testid="live-range" aria-label={pair} min={0} max={100} value={range}
              onChange={e => slide(Number(e.target.value))} />
          </>}
        </div>}
    </div>
    {view && <>
      <div className="lv-row lv-actions">
        {!source && <Control title={title} id="pick" disabled={trace.capture || !canInteract && !selected} pressed={picking || !!selected}
          onClick={() => { reset(); pick(!picking && !selected) }}>
          <MousePointerSquareDashed size={16} aria-hidden />{title}
        </Control>}
        {!source && onDevelop && <Control title={zh ? '开发并验收' : 'Develop and verify'} id="develop"
          disabled={busy || !canInteract || picking || typing} onClick={() => {
            if (!busy && latest.current?.digest === view.digest) onDevelop(view, trace.spec)
          }}><ScanLine size={15} aria-hidden /><span>{zh ? '开发并验收' : 'Develop and verify'}</span></Control>}
        <Control title={zh ? '输入文字' : 'Type text'} id="text" pressed={typing} disabled={!canInteract}
          onClick={() => { reset(); type(!typing) }}><Keyboard size={16} aria-hidden /></Control>
        <span className="grow" />
        {previous && <Control id="compare" title={pair} disabled={trace.locked || paused} pressed={compare}
          onClick={() => { reset(); slide(50); compareTo(!compare) }}>
          <Columns2 size={15} aria-hidden />{pair}
        </Control>}
        {!previous && <small>{view.width} × {view.height}</small>}
      </div>
      {picking && <p role="status" className="lv-help">{note.trim()
        ? zh ? '页面已更新，修改意见已保留。请重新点选元素。' : 'Page updated. Pick again to keep your note.'
        : zh ? '点选想修改的元素，按 Esc 取消。' : 'Pick an element to edit. Esc cancels.'}</p>}
      {typing && <div className="lv-row lv-type">
        <input autoFocus aria-label={zh ? '输入到预览' : 'Type into preview'} data-testid="live-input"
          autoComplete="off" maxLength={2048} value={input} placeholder={zh ? '发送到页面焦点，勿输入密钥' : 'Send to focused field. No secrets.'}
          onChange={e => write(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); submit() }
          }} />
        <Control id="input-send" disabled={!input} title={zh ? '输入到页面' : 'Send to page'} onClick={submit}>
          <ArrowUpRight size={16} aria-hidden />
        </Control>
      </div>}
      {!source && selected && target && <div className="lv-edit" data-testid="live-selection">
        <div className="lv-row">
          <strong>{maskText(target.label || target.tag)}</strong>
          <code>{maskText(target.selector)}</code>
          <Control id="cancel" title={zh ? '取消点选' : 'Cancel selection'} onClick={reset}><X size={14} aria-hidden /></Control>
        </div>
        <textarea autoFocus rows={2} maxLength={1200} value={note} onChange={e => edit(e.target.value)}
          data-testid="live-note" aria-label={zh ? '修改意见' : 'Change request'}
          placeholder={zh ? '希望这里怎么改？' : 'What should change here?'} />
        <div className="lv-row">
          <small>{busy ? zh ? '任务结束后可提交' : 'Wait for this task to finish' : zh ? '在对话中确认后发送' : 'Review in chat before sending'}</small>
          <button type="button" className="lv-primary" data-testid="live-draft" disabled={!note.trim() || busy}
            onClick={() => {
              if (busy || !note.trim() || selected.view.digest !== latest.current?.digest) return notify('live_stale')
              anchor.current = selected
              match(undefined)
              if (trace.spec) onDraft(selected.view, selected.target, note.trim(), trace.spec)
              else onDraft(selected.view, selected.target, note.trim())
              reset()
            }}>{zh ? '带入对话' : 'Add to chat'} <ArrowUpRight size={14} aria-hidden /></button>
        </div>
      </div>}
      {notice && <p className="lv-danger lv-help" role="alert" data-testid="live-error">{label(notice, zh)}</p>}
      {trace.panel}
      <footer className="lv-status" data-testid="live-version">
        {compare && previous ? <div className="lv-row">
          <span>{zh ? '修改前' : 'Before'} · {previous.digest.slice(0, 8)}</span>
          <span>{zh ? '当前' : 'Current'} · {view.digest.slice(0, 8)}</span>
        </div> : <div className="lv-row">
          <span>{paused ? zh ? '画面已暂停' : 'Preview paused' : view.stack?.framework
            ? frameworkName(view.stack) + (zh ? ' 运行中' : ' running') : view.stack ? zh ? '前后端运行中' : 'Services active'
            : previous ? zh ? '已刷新' : 'Updated' : zh ? '离线运行中' : 'Running offline'}</span>
          {located && <span data-testid="live-located">{located === 'waiting' ? zh ? '正在定位' : 'Locating'
            : located === 'found' ? zh ? '已找到原元素' : 'Original element found' : zh ? '未定位原元素' : 'Element not located'}</span>}
          {!!view.errors && <span className="lv-danger"><CircleAlert size={13} aria-hidden />
            {view.errors} {zh ? '条页面错误' : 'page errors'}</span>}
          <code title={maskText(view.files.join('\n'))}>{view.digest.slice(0, 8)}</code>
        </div>}
      </footer>
    </>}
  </section>
}
