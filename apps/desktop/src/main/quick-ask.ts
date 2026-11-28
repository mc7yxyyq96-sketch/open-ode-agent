/**
 * BL-375: global quick-launcher hotkey + always-on-top floating mini window.
 * Ask from any app; the answer streams here. Clean-room — no Yan Agent code.
 */
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  QUICK_ASK_ACCELERATOR,
  attachedPathsNote,
  attachmentsLabel,
  classifyDropPath,
  quickAskChrome,
  quickAskHotkeyLabel,
  type QuickAskDrop,
} from '../shared/quick-ask'
import { getNativeLocale, type NativeLocale } from '../shared/native-text'
import fs from 'node:fs'
import { runQuickAskTurn } from './quick-ask-run'
import { isTrustedMainFrame, isTrustedWindowFrame } from './window-guards'

/** Quick Ask chats have no project: they run in an empty folder under the app data */
function quickAskFolder(): string {
  const dir = path.join(app.getPath('userData'), 'quick-ask')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const here = path.dirname(fileURLToPath(import.meta.url))

type ServerInfo = { url: string; token: string }

export type QuickAskHost = {
  toggle(): void
  show(opts?: { paths?: string[]; focus?: boolean }): void
  hide(): void
  hotkey(): { accelerator: string; registered: boolean }
  dispose(): void
}

function miniHtml(locale: NativeLocale, registered: boolean): string {
  const c = quickAskChrome(locale, registered)
  const zh = locale === 'zh-CN'
  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8" />
  <title>${c.title}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: rgba(18, 18, 22, 0.94);
      --line: rgba(168, 85, 247, 0.45);
      --text: #f4f4f5;
      --muted: rgba(244, 244, 245, 0.62);
      --accent: #a855f7;
      --btn: #7c3aed;
      --btn-h: #6d28d9;
      --danger: #ef4444;
    }
    html, body { margin: 0; padding: 0; background: transparent; overflow: hidden;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
      color: var(--text); user-select: none; }
    .shell {
      margin: 8px; padding: 12px 12px 10px; border-radius: 14px;
      background: var(--bg); border: 1px solid var(--line);
      box-shadow: 0 14px 40px rgba(0,0,0,0.5), 0 0 0 1px rgba(168,85,247,0.12) inset;
      backdrop-filter: blur(14px); display: flex; flex-direction: column; gap: 8px;
      min-height: calc(100vh - 16px); box-sizing: border-box;
    }
    .top { display: flex; align-items: center; gap: 8px; -webkit-app-region: drag; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent);
      box-shadow: 0 0 10px var(--accent); flex: none; }
    .title { font-weight: 600; flex: 1; min-width: 0; }
    .hint { color: var(--muted); font-size: 11px; }
    .iconbtn {
      -webkit-app-region: no-drag; border: 0; background: transparent; color: var(--muted);
      cursor: pointer; font-size: 16px; line-height: 1; padding: 2px 6px; border-radius: 6px;
    }
    .iconbtn:hover { background: rgba(255,255,255,0.08); color: var(--text); }
    textarea {
      -webkit-app-region: no-drag; width: 100%; min-height: 64px; max-height: 120px; resize: none;
      box-sizing: border-box; border-radius: 10px; border: 1px solid rgba(255,255,255,0.1);
      background: rgba(0,0,0,0.28); color: var(--text); padding: 10px 12px;
      font: inherit; outline: none;
    }
    textarea:focus { border-color: rgba(168,85,247,0.7); }
    .row { display: flex; gap: 8px; align-items: center; -webkit-app-region: no-drag; }
    .atts { flex: 1; color: var(--muted); font-size: 11px; min-width: 0;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    button.primary, button.ghost, button.stop {
      -webkit-app-region: no-drag; border: 0; cursor: pointer; font-weight: 600;
      padding: 7px 12px; border-radius: 8px; font: inherit;
    }
    button.primary { background: var(--btn); color: white; }
    button.primary:hover { background: var(--btn-h); }
    button.primary:disabled { opacity: 0.45; cursor: default; }
    button.ghost { background: rgba(255,255,255,0.06); color: var(--text); }
    button.ghost:hover { background: rgba(255,255,255,0.12); }
    button.stop { background: var(--danger); color: white; display: none; }
    .drop {
      -webkit-app-region: no-drag; border: 1px dashed rgba(168,85,247,0.35); border-radius: 10px;
      color: var(--muted); font-size: 12px; padding: 8px 10px; text-align: center;
    }
    .drop.over { border-color: var(--accent); color: var(--text); background: rgba(168,85,247,0.08); }
    .answer {
      -webkit-app-region: no-drag; flex: 1; min-height: 80px; max-height: 220px; overflow: auto;
      padding: 10px 12px; border-radius: 10px; background: rgba(0,0,0,0.22);
      border: 1px solid rgba(255,255,255,0.06); white-space: pre-wrap; word-break: break-word;
      user-select: text; color: var(--text); font-size: 12.5px;
    }
    .answer:empty::before { content: attr(data-placeholder); color: var(--muted); }
    .answer.busy::after { content: '▋'; color: var(--accent); animation: blink 1s step-end infinite; }
    @keyframes blink { 50% { opacity: 0; } }
    .status { color: var(--muted); font-size: 11px; min-height: 14px; }
  </style>
</head>
<body>
  <div class="shell" id="shell">
    <div class="top">
      <span class="dot" aria-hidden="true"></span>
      <div class="title">${c.title}</div>
      <div class="hint" id="hint">${c.hint}</div>
      <button class="iconbtn" id="close" title="${c.close}" aria-label="${c.close}">×</button>
    </div>
    <textarea id="q" placeholder="${c.placeholder}" rows="3"></textarea>
    <div class="drop" id="drop">${c.drop}</div>
    <div class="row">
      <span class="atts" id="atts"></span>
      <button class="ghost" id="open" type="button">${c.open}</button>
      <button class="stop" id="stop" type="button">${c.stop}</button>
      <button class="primary" id="send" type="button">${c.send}</button>
    </div>
    <div class="answer" id="answer" data-placeholder="${c.waiting}"></div>
    <div class="status" id="status"></div>
  </div>
  <script>
    const ui = {
      waiting: ${JSON.stringify(c.waiting)},
      approval: ${JSON.stringify(c.approval)},
      starting: ${JSON.stringify(c.starting)},
      failed: ${JSON.stringify(c.failed)},
      empty: ${JSON.stringify(c.empty)},
      drop: ${JSON.stringify(c.drop)},
    }
    const q = document.getElementById('q')
    const send = document.getElementById('send')
    const stop = document.getElementById('stop')
    const open = document.getElementById('open')
    const close = document.getElementById('close')
    const answer = document.getElementById('answer')
    const status = document.getElementById('status')
    const atts = document.getElementById('atts')
    const drop = document.getElementById('drop')
    let busy = false
    let sessionId = null
    function setBusy(v) {
      busy = v
      send.disabled = v || !q.value.trim()
      stop.style.display = v ? 'inline-block' : 'none'
      answer.classList.toggle('busy', v)
    }
    function setAnswer(t) { answer.textContent = t || '' }
    window.quickAsk.onState((s) => {
      if (typeof s.attsLabel === 'string') atts.textContent = s.attsLabel
      if (s.sessionId) sessionId = s.sessionId
      if (s.phase === 'delta' && typeof s.text === 'string') setAnswer(s.text)
      if (s.phase === 'status' && typeof s.text === 'string') status.textContent = s.text
      if (s.phase === 'done') {
        setBusy(false)
        if (!answer.textContent) setAnswer(ui.empty)
        status.textContent = s.text || ''
      }
      if (s.phase === 'error') {
        setBusy(false)
        status.textContent = s.text || ui.failed
      }
      if (s.phase === 'approval') {
        status.textContent = ui.approval
      }
      // a new ask starts: keep Stop up until its done / error (this used to clear busy, so Stop never showed)
      if (s.phase === 'reset') {
        setAnswer('')
        status.textContent = ''
        setBusy(true)
      }
      if (s.phase === 'paths') {
        atts.textContent = s.attsLabel || ''
      }
    })
    const go = () => {
      const text = q.value.trim()
      if (!text || busy) return
      setBusy(true)
      setAnswer('')
      status.textContent = ui.waiting
      answer.setAttribute('data-placeholder', ui.waiting)
      window.quickAsk.send(text)
    }
    send.addEventListener('click', go)
    stop.addEventListener('click', () => window.quickAsk.stop())
    open.addEventListener('click', () => window.quickAsk.open(sessionId))
    close.addEventListener('click', () => window.quickAsk.hide())
    q.addEventListener('input', () => { send.disabled = busy || !q.value.trim() })
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go() }
      if (e.key === 'Escape') { e.preventDefault(); window.quickAsk.hide() }
    })
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); window.quickAsk.hide() }
    })
    ;['dragenter','dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.add('over')
    }))
    ;['dragleave','drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.remove('over')
    }))
    drop.addEventListener('drop', (e) => {
      const files = [...(e.dataTransfer?.files || [])].map((f) => f.path).filter(Boolean)
      if (files.length) window.quickAsk.drop(files)
    })
    send.disabled = true
    setTimeout(() => q.focus(), 60)
  </script>
</body>
</html>`
}

export function setupQuickAsk(o: {
  serverInfo: () => Promise<ServerInfo | undefined>
  showMain(): BrowserWindow
  /** Tell the main renderer to open a session / shortcuts / new assistant chat. */
  tellMain(channel: string, payload?: unknown): void
  locale?: () => NativeLocale
  /** AL-a 应用锁: while locked the mini window stays shut and the main window (its lock screen) comes up instead */
  locked?: () => boolean
}): QuickAskHost {
  let win: BrowserWindow | undefined
  let registered = false
  let drops: QuickAskDrop[] = []
  let sessionId: string | undefined
  let abort: AbortController | undefined
  /** an ask is under way (the mini window shows Stop) */
  let asking = false
  const off = process.env.ODE_NO_GLOBAL_SHORTCUT === '1'

  const locale = () => o.locale?.() ?? getNativeLocale()

  const push = (state: Record<string, unknown>) => {
    if (!win || win.isDestroyed()) return
    win.webContents.send('quick-ask:state', state)
  }

  const ensure = () => {
    if (win && !win.isDestroyed()) return win
    win = new BrowserWindow({
      width: 420,
      height: 380,
      minWidth: 360,
      minHeight: 280,
      frame: false,
      transparent: true,
      resizable: true,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      show: false,
      webPreferences: {
        preload: path.join(here, '../preload/quick-ask.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(miniHtml(locale(), registered)))
    win.on('closed', () => {
      win = undefined
    })
    return win
  }

  const setDrops = (paths: string[]) => {
    const next: QuickAskDrop[] = []
    for (const p of paths) {
      let isDir: boolean | undefined
      try {
        isDir = fs.existsSync(p) && fs.statSync(p).isDirectory()
      } catch {
        isDir = undefined
      }
      const d = classifyDropPath(p, isDir)
      if (d && !next.some((x) => x.path === d.path)) next.push(d)
      if (next.length >= 20) break
    }
    drops = next
    push({ phase: 'paths', attsLabel: attachmentsLabel(drops.length, locale()), paths: drops.map((d) => d.path) })
  }

  async function runAsk(text: string) {
    abort?.abort()
    abort = new AbortController()
    const me = abort
    const signal = abort.signal
    asking = true
    push({ phase: 'reset' })
    push({ phase: 'status', text: quickAskChrome(locale(), registered).waiting })
    const info = await o.serverInfo().catch(() => undefined)
    if (signal.aborted) return
    if (!info) {
      asking = false
      push({ phase: 'error', text: quickAskChrome(locale(), registered).starting })
      return
    }
    const c = quickAskChrome(locale(), registered)
    await runQuickAskTurn({
      server: info,
      text: text + attachedPathsNote(drops, locale()),
      sessionId,
      cwd: quickAskFolder(),
      signal,
      push,
      onSession: (id) => (sessionId = id),
      onSent: () => {
        drops = []
        push({ phase: 'paths', attsLabel: '' })
      },
      words: { failed: c.failed, chatGone: c.chatGone, chatBusy: c.chatBusy },
    })
    if (abort === me) asking = false
  }

  const show = (opts?: { paths?: string[]; focus?: boolean }) => {
    if (o.locked?.()) return void o.showMain()
    const w = ensure()
    if (opts?.paths?.length) setDrops(opts.paths)
    const reveal = () => {
      if (w.isDestroyed()) return
      if (!w.isVisible()) w.show()
      if (opts?.focus !== false) w.focus()
      push({ phase: 'status', text: '', attsLabel: attachmentsLabel(drops.length, locale()), sessionId })
    }
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', reveal)
    else reveal()
  }

  const hide = () => {
    // the answer stops streaming here (the turn itself goes on in its chat); the window must not stay busy
    if (asking) push({ phase: 'done', text: '', sessionId })
    asking = false
    abort?.abort()
    if (win && !win.isDestroyed()) win.hide()
  }

  const toggle = () => {
    if (win && !win.isDestroyed() && win.isVisible()) hide()
    else show()
  }

  if (!off) {
    try {
      registered = globalShortcut.register(QUICK_ASK_ACCELERATOR, () => toggle())
    } catch {
      registered = false
    }
  }

  const checkMain = (e: Electron.IpcMainInvokeEvent) => {
    if (!isTrustedMainFrame(e, (wc) => BrowserWindow.fromWebContents(wc))) throw new Error('bad sender')
  }
  ipcMain.handle('quick-ask:hotkey', (e) => (checkMain(e), { accelerator: QUICK_ASK_ACCELERATOR, registered, label: quickAskHotkeyLabel() }))
  ipcMain.handle('quick-ask:demo', (e, payload: { show?: boolean; paths?: string[] } | null) => {
    checkMain(e)
    if (!payload || payload.show === false) {
      hide()
      return { ok: true as const, registered }
    }
    show({ paths: payload.paths, focus: true })
    return { ok: true as const, registered }
  })
  ipcMain.on('quick-ask:send', (e, text: unknown) => {
    if (!isTrustedWindowFrame(e, win)) return
    if (typeof text !== 'string' || !text.trim() || o.locked?.()) return
    void runAsk(text.trim().slice(0, 8000)).catch(() => {})
  })
  ipcMain.on('quick-ask:stop', (e) => {
    if (!isTrustedWindowFrame(e, win)) return
    asking = false
    abort?.abort()
    if (sessionId) {
      void o.serverInfo().then((info) => {
        if (!info || !sessionId) return
        void fetch(`${info.url}/api/sessions/${sessionId}/abort`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${info.token}` },
        }).catch(() => {})
      })
    }
    push({ phase: 'done', text: '', sessionId })
  })
  ipcMain.on('quick-ask:hide', (e) => {
    if (!isTrustedWindowFrame(e, win)) return
    hide()
  })
  ipcMain.on('quick-ask:open', (e, id: unknown) => {
    if (!isTrustedWindowFrame(e, win)) return
    const winMain = o.showMain()
    if (o.locked?.()) {
      if (winMain.isMinimized()) winMain.restore()
      winMain.focus()
      return
    }
    const sid = typeof id === 'string' && id ? id : sessionId
    if (sid) o.tellMain('quick-ask:open-session', sid)
    else o.tellMain('quick-ask:new-assistant')
    if (winMain.isMinimized()) winMain.restore()
    winMain.focus()
  })
  ipcMain.on('quick-ask:drop', (e, paths: unknown) => {
    if (!isTrustedWindowFrame(e, win) || o.locked?.()) return
    if (!Array.isArray(paths)) return
    setDrops(paths.filter((p): p is string => typeof p === 'string'))
  })

  return {
    toggle,
    show,
    hide,
    hotkey: () => ({ accelerator: QUICK_ASK_ACCELERATOR, registered }),
    dispose: () => {
      if (registered) globalShortcut.unregister(QUICK_ASK_ACCELERATOR)
      registered = false
      abort?.abort()
      ipcMain.removeHandler('quick-ask:hotkey')
      ipcMain.removeHandler('quick-ask:demo')
      ipcMain.removeAllListeners('quick-ask:send')
      ipcMain.removeAllListeners('quick-ask:stop')
      ipcMain.removeAllListeners('quick-ask:hide')
      ipcMain.removeAllListeners('quick-ask:open')
      ipcMain.removeAllListeners('quick-ask:drop')
      hide()
      if (win && !win.isDestroyed()) win.destroy()
      win = undefined
    },
  }
}
