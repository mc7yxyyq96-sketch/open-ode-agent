import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type { LiveAction, LiveAsset, LiveBrowser, LiveFrame, LiveProject, LiveTarget, LiveViewport, VisualFinding, VisualSpec } from '../live-types'
import { killCommandTree } from '../sandbox/shell'
import { redactAs } from '../secrets/redact-kinds'
import { visualPixels, visualScan, visualStep } from './visual-observer'
import { chromiumExecutable } from './work-browser-native'
import { WorkspaceReadError } from './work-read'
import { frameworkResource } from './framework-response'

// Both documents are synthetic. The only trusted page is a chrome-less frame
// holder. A sandboxed, opaque origin runs the project with no path to the
// desktop's renderer, CDP connection, user profile, or local file system.
const origin = 'https://preview.invalid'
const holder = origin + '/.ode-frame'
const policy = [
  'sandbox allow-scripts', "default-src 'none'", "base-uri 'none'", "form-action 'none'",
  "object-src 'none'", "worker-src 'none'", "frame-src 'none'", 'frame-ancestors ' + origin,
  "script-src 'unsafe-inline' " + origin, "style-src 'unsafe-inline' " + origin,
  'font-src data: ' + origin, 'img-src data: ' + origin, 'connect-src ' + origin,
].join('; ')
const permissions = ['accelerometer', 'autoplay', 'camera', 'clipboard-read', 'clipboard-write', 'display-capture', 'fullscreen',
  'gamepad', 'geolocation', 'gyroscope', 'hid', 'idle-detection', 'local-fonts', 'magnetometer', 'microphone', 'midi',
  'payment', 'picture-in-picture', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb', 'web-share', 'xr-spatial-tracking']
  .map(name => name + '=()').join(', ')

function response(asset: LiveAsset, container: boolean) {
  const mime = /^(?:text\/[^;]+|image\/svg\+xml)$/i.test(asset.mime) ? asset.mime + '; charset=utf-8' : asset.mime
  return {
    responseCode: 200,
    responseHeaders: [
      { name: 'Content-Type', value: mime },
      { name: 'Content-Security-Policy', value: container
        ? "default-src 'none'; style-src 'unsafe-inline'; frame-src " + origin + "; base-uri 'none'; form-action 'none'" : policy },
      { name: 'Permissions-Policy', value: permissions },
      { name: 'X-Content-Type-Options', value: 'nosniff' },
      { name: 'X-DNS-Prefetch-Control', value: 'off' },
      { name: 'Referrer-Policy', value: 'no-referrer' },
      { name: 'Cache-Control', value: 'no-store' },
      { name: 'Access-Control-Allow-Origin', value: '*' },
    ],
    body: asset.bytes.toString('base64'),
  }
}

function resource(project: LiveProject) {
  const root = project.entry.slice(0, project.entry.lastIndexOf('/') + 1)
  const page = origin + '/' + (project.stack?.framework ? '' : encodeURIComponent(project.entry.slice(root.length)))
  const html = '<!doctype html><meta charset="utf-8"><style>body{margin:0;overflow:hidden}iframe{border:0;width:100vw;height:100vh;display:block}</style>' +
    '<iframe sandbox="allow-scripts" src="' + page + '"></iframe>'
  const container = { mime: 'text/html; charset=utf-8', bytes: Buffer.from(html) }
  let loaded = false, opened = false
  return async (url: string, method: string, type: string) => {
    if (method !== 'GET') return
    if (!loaded && type === 'Document' && url === holder) {
      loaded = true
      return response(container, true)
    }
    if (type === 'Document') {
      if (opened || !loaded || url !== page) return
      opened = true
    }
    if (!opened || url.length > 4096 || !url.startsWith(origin + '/')) return
    try {
      const pathname = new URL(url).pathname
      if (project.stack?.framework) {
        const asset = await frameworkResource(project, new URL(url), type)
        return asset && response(asset, false)
      }
      if (/%(?:2f|5c)/i.test(pathname)) return
      const name = decodeURIComponent(pathname.slice(1))
      if (/[:\\\p{Cc}\p{Cf}]/u.test(name) || name.split('/').some(s => !s || s.startsWith('.'))) return
      const selected = project.assets.get(root + name)
      if (project.readStack) {
        // GET-only, no browser cookies/credentials or user-controlled host.
        const api = name.startsWith('api/') && (type === 'Fetch' || type === 'XHR')
        if (!api && (!selected || selected.mime === 'application/octet-stream')) return
        const stack = await project.readStack(pathname + new URL(url).search)
        if (!stack) return
        if (api) {
          if (!/^(?:application\/json|text\/plain)(?:;|$)/i.test(stack.mime)) return
        } else if (selected?.mime !== stack.mime.split(';')[0]?.toLowerCase()) return
        return response(stack, false)
      }
      const asset = selected
      if (asset?.mime === 'application/octet-stream') return
      if (asset) return response(asset, false)
    } catch { /* Invalid URL or percent escape. Never fall back to disk or the network. */ }
    return
  }
}

// Offline emulation and Fetch interception also apply to same-origin calls.
// Disable non-HTTP channels before the first project script can run. These
// restrictions complement the browser's sandbox and the response headers.
const lockdown = String.raw`(() => {
  for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceTransport','WebTransport','WebSocket',
    'WebSocketStream','SharedWorker','Worker','Notification','showOpenFilePicker','showDirectoryPicker','showSaveFilePicker']) {
    Object.defineProperty(window, name, {value: undefined, configurable: false, writable: false})
  }
  addEventListener('click', event => {
    const link = event.target?.closest?.('a[href],area[href]')
    if (link && !link.getAttribute('href').startsWith('#')) event.preventDefault()
  }, true)
})()`

// Run in a named isolated world so the project cannot replace DOM methods or
// getters used for picking. Input and CSS selectors are values, never source.
const inspect = String.raw`function (op, x, y, selector) {
  const title = document.title.slice(0, 120)
  let el
  if (op === 'pick' || op === 'click') {
    const hit = document.elementFromPoint(x, y)
    el = hit?.closest('button, input, a[href], label, textarea, select, [role="button"], [role="tab"], [contenteditable]') || hit
  } else if (op === 'locate') {
    try {
      const matches = document.querySelectorAll(selector)
      if (matches.length === 1) el = matches[0]
    } catch {}
  }
  if (!el || !el.isConnected) return {title}
  const tag = el.localName
  let rect = el.getBoundingClientRect()
  if (op === 'locate' && (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight)) {
    el.scrollIntoView({behavior:'instant', block:'center', inline:'center'})
    rect = el.getBoundingClientRect()
  }
  if (!rect.width || !rect.height || !el.checkVisibility({visibilityProperty: true, opacityProperty: true})) return {title}
  if (op === 'locate') {
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right)
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom)
    if (right <= left || bottom <= top) return {title}
    const center = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    if (!center || !(el.contains(center) || center.contains(el))) return {title}
  }
  if (op === 'pick' || op === 'click') {
    const chain = []
    let n = el
    while (n && chain.length < 28) {
      const id = n.getAttribute('id')
      const test = n.getAttribute('data-testid')
      const anchors = []
      if (id && id.length <= 80) anchors.push('#' + CSS.escape(id))
      if (test && test.length <= 80) anchors.push('[data-testid="' + CSS.escape(test) + '"]')
      const anchor = anchors.find(s => document.querySelectorAll(s).length === 1)
      if (anchor) { chain.unshift(anchor); break }
      let component = CSS.escape(n.localName)
      const siblings = n.parentElement?.children
      if (siblings && siblings.length > 1) {
        const like = Array.from(siblings).filter(other => other.localName === n.localName)
        if (like.length > 1) component += ':nth-of-type(' + (like.indexOf(n) + 1) + ')'
      }
      chain.unshift(component)
      n = n.parentElement
    }
    selector = chain.join(' > ')
    if (selector.length > 512 || document.querySelector(selector) !== el || document.querySelectorAll(selector).length !== 1) return {title}
  }
  const editable = 'input,textarea,select,option,[contenteditable],[role="textbox"]'
  const label = el.closest(editable) || el.querySelector(editable) ? '' :
    (el.getAttribute('aria-label') || el.getAttribute('alt') || el.innerText || '').split('\n')[0]
  return {title, target:{selector, tag, label: label.slice(0, 128), x:rect.x, y:rect.y, width:rect.width, height:rect.height}}
}`

const clean = (value: string) => redactAs(redactAs(value, 'command'), 'output').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
const keyCodes = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }
type Send = (method: string, params?: object) => Promise<any>
function invalid() { return new WorkspaceReadError('Invalid preview action or viewport.') }

async function interact(send: Send, action: LiveAction) {
  switch (action.kind) {
    case 'pick':
    case 'locate': return
    case 'scroll':
      if (!Number.isFinite(action.deltaY) || Math.abs(action.deltaY) > 4000) throw invalid()
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: action.x, y: action.y, deltaX: 0, deltaY: action.deltaY })
      break
    case 'click': {
      const { x, y } = action
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
      break
    }
    case 'type':
      if (action.text.length > 2048) throw invalid()
      await send('Input.insertText', { text: action.text })
      break
    case 'key': {
      if (!Object.hasOwn(keyCodes, action.key)) throw invalid()
      const key = { key: action.key, code: action.key, windowsVirtualKeyCode: keyCodes[action.key] }
      await send('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: action.key === 'Enter' ? '\r' : undefined })
      await send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' })
      break
    }
    default: throw invalid()
  }
  await delay(action.kind === 'scroll' ? 75 : 20)
}

function target(value: LiveTarget | undefined) {
  if (!value || !value.selector || value.selector.length > 512 || clean(value.selector) !== value.selector ||
      !/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(value.tag) || value.width <= 0 || value.height <= 0 ||
      ![value.x, value.y, value.width, value.height].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)) return
  return { ...value, label: clean(value.label) }
}

export async function openLiveBrowser(cwd: string, project: LiveProject, viewport: LiveViewport, signal?: AbortSignal): Promise<LiveBrowser> {
  const { frame, close } = await openAuditBrowser(cwd, project, viewport, signal)
  return { frame, close }
}

type Probe = { code?: VisualFinding['code']; x: number; y: number; labelBox?: number[] }
type Layout = { width: number; height: number; issues: VisualFinding[] }

// This extra interface is internal to the auditor, never a client action.
export async function openAuditBrowser(cwd: string, project: LiveProject, viewport: LiveViewport, signal?: AbortSignal) {
  const { width, height } = viewport
  if (!Number.isInteger(width) || width < 320 || width > 1440 || !Number.isInteger(height) || height < 360 || height > 1200)
    throw invalid()
  const info = project.assets.get(project.entry)
  if (!info || (project.stack?.framework ? !project.readStack : !/^text\/html(?:;|$)/i.test(info.mime)))
    throw new WorkspaceReadError('No preview entry document.')
  const serve = resource(project)
  signal?.throwIfAborted()
  const program = await chromiumExecutable(cwd)
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ode-live-'))
  const cleanup = () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
  const start = () => spawn(program, [
    '--headless', '--remote-debugging-pipe', '--no-startup-window', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-quic',
    '--disable-default-apps', '--disable-gpu', '--dns-prefetch-disable', '--disable-notifications', '--disable-breakpad',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--proxy-server=http://offline.invalid:1', '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--user-data-dir=' + path.join(dir, 'profile'),
  ], {
    cwd: dir, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: process.platform === 'win32'
      ? { SystemRoot: 'C:\\Windows', USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir, TEMP: dir, TMP: dir }
      : { HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, LANG: 'C.UTF-8', PATH: '/usr/bin:/bin' },
  })
  let child: ReturnType<typeof start>
  try {
    child = start()
  } catch {
    await cleanup()
    throw new WorkspaceReadError('Cannot start Chromium.')
  }
  const input = child.stdio[3], output = child.stdio[4]
  const exited = new Promise<void>(resolve => {
    child.once('exit', () => resolve())
    child.once('error', () => resolve())
  })
  if (!(input instanceof Writable) || !(output instanceof Readable)) {
    killCommandTree(child)
    await exited
    await cleanup()
    throw new WorkspaceReadError('No private preview pipe.')
  }

  let closing: Promise<void> | undefined
  let seq = 0, errors = 0, calls = 0
  let outstanding = 0, lastResponse = 0
  // A load event does not cover a fetch fired by the app. Wait for intercepted
  // responses and the next paint, with a limit for stalled or polling pages.
  async function settle() {
    if (!project.readStack) return
    const deadline = performance.now() + 2500
    while (!closing && (outstanding || performance.now() - lastResponse < 50)) {
      if (performance.now() >= deadline) throw new WorkspaceReadError('Preview requests did not settle.')
      await delay(15, undefined, { signal })
    }
    if (closing) throw closed()
  }
  let sessionId: string | undefined, world: number
  let holderId: string, pixelsWorld: number | undefined
  let failure = 'Preview stopped.'
  let loaded = false, active = false
  // Request/response commands are serialized. Interception events must be
  // answered immediately even while Page.navigate waits for its content.
  let pending: { id: number; resolve: (data: any) => void; reject: (reason: Error) => void } | undefined
  const closed = () => new WorkspaceReadError(failure)
  const shutdown = async () => {
    clearTimeout(lifetime)
    signal?.removeEventListener('abort', stop)
    pending?.reject(closed())
    pending = undefined
    if (!input.destroyed) input.end(JSON.stringify({ method: 'Browser.close', id: ++seq }) + '\0')
    await Promise.race([exited, delay(600, undefined, { ref: false })])
    if (child.exitCode === null && child.signalCode === null) killCommandTree(child)
    await exited
    output.destroy()
    input.destroy()
    await cleanup()
  }
  const close = () => closing ??= shutdown()
  const stop = () => { void close().catch(() => {}) }
  const timeout = (ms: number) => setTimeout(() => { failure = 'Chromium preview timed out.'; stop() }, ms)
  // The service separately retires inactive views. Bound even a continually
  // refreshed tab and any scripts which keep running inside it.
  const lifetime = timeout(30 * 60_000)
  lifetime.unref()
  const write = (method: string, params: object, sid?: string) => {
    if (closing || input.destroyed || input.writableLength > (project.stack?.framework ? 32_000_000 : 16_000_000)) throw closed()
    input.write(JSON.stringify({ method, params, sessionId: sid, id: ++seq }) + '\0')
  }
  const command = (method: string, params: object = {}, sid?: string) =>
    new Promise<any>((resolve, reject) => {
      if (pending) throw new WorkspaceReadError('The preview is busy.')
      write(method, params, sid)
      pending = { id: seq, resolve, reject }
    })
  const send: Send = (method, params) => command(method, params, sessionId)
  const handle = ({ method, params, id, error, result, sessionId: source }: any) => {
    if (closing) return
    const reply = pending
    if (reply && reply.id === id) {
      pending = undefined
      if (error) reply.reject(new WorkspaceReadError('Chromium rejected the preview action.'))
      else reply.resolve(result)
      return
    }
    if (!sessionId || source !== sessionId) return
    if (method === 'Fetch.requestPaused') {
      if (++calls > 2048) return stop()
      const { requestId, resourceType, request } = params
      outstanding++
      void serve(request.url, request.method, resourceType).then(data => {
        if (closing) return
        if (data) write('Fetch.fulfillRequest', { requestId, ...data }, sessionId)
        else {
          errors++
          write('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId)
        }
      }).catch(stop).finally(() => {
        outstanding--
        lastResponse = performance.now()
      })
    } else if (method === 'Page.loadEventFired') loaded = true
    else if (method === 'Page.javascriptDialogOpening') write('Page.handleJavaScriptDialog', { accept: false }, sessionId)
    else if (method === 'Runtime.exceptionThrown' || (method === 'Log.entryAdded' && params.entry?.level === 'error') ||
        (method === 'Runtime.consoleAPICalled' && params.type === 'error')) errors++
    else if (method === 'Inspector.targetCrashed' || method === 'Inspector.detached') stop()
  }
  let buffer = ''
  output.setEncoding('utf8')
  output.on('data', (chunk: string) => {
    if (closing) return
    try {
      buffer += chunk
      if (buffer.length > 5_000_000) return stop()
      for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
        const message = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (message) handle(JSON.parse(message))
      }
    } catch { stop() }
  })
  output.on('error', stop)
  output.on('end', stop)
  input.on('error', stop)
  void exited.then(stop)
  signal?.addEventListener('abort', stop, { once: true })

  const startup = timeout(12_000)
  try {
    signal?.throwIfAborted()
    await command('Browser.setDownloadBehavior', { behavior: 'deny' })
    const { targetId } = await command('Target.createTarget', { url: 'about:blank' })
    sessionId = (await command('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Network.enable')
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await send('Network.setBypassServiceWorker', { bypass: true })
    await send('Fetch.enable')
    await send('Page.enable')
    await send('Page.setInterceptFileChooserDialog', { enabled: true })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: lockdown })
    await send('Runtime.enable')
    await send('Log.enable')
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    const nav = await send('Page.navigate', { url: holder })
    if (nav.errorText || nav.isDownload) throw new WorkspaceReadError('Cannot load the preview.')
    while (!loaded && !closing) await delay(15)
    const { frameTree } = await send('Page.getFrameTree')
    holderId = frameTree.frame.id
    const page = frameTree.childFrames?.[0]?.frame
    if (frameTree.frame.url !== holder || !page || !page.url.startsWith(origin + '/')) throw new WorkspaceReadError('Failed to isolate the preview.')
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: page.id, worldName: 'ode-preview' })
    if (!Number.isSafeInteger(executionContextId)) throw closed()
    world = executionContextId
  } catch (err) {
    await close()
    throw err
  } finally { clearTimeout(startup) }

  const observe = async (...args: unknown[]): Promise<{ title: string; target?: LiveTarget }> => {
    const observation = await send('Runtime.callFunctionOn', {
      executionContextId: world, functionDeclaration: inspect, arguments: args.map(value => ({ value })), returnByValue: true,
    })
    const info = observation.result?.value
    if (observation.exceptionDetails || typeof info?.title !== 'string') throw new WorkspaceReadError('Failed to inspect this preview.')
    return { title: clean(info.title), target: target(info.target) }
  }
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (closing) throw closed()
    if (active) throw new WorkspaceReadError('The preview is busy.')
    active = true
    const timer = timeout(5000)
    try { return await work() }
    finally { active = false; clearTimeout(timer) }
  }

  async function screenshot(): Promise<string> {
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 87, fromSurface: true, captureBeyondViewport: false })
    if (closing || typeof data !== 'string' || !data.startsWith('/9j/') || data.length > 4_500_000) throw closed()
    return data
  }

  const frame = (action?: LiveAction): Promise<LiveFrame> => exclusive(async () => {
      if (action && 'x' in action && (!Number.isFinite(action.x) || action.x < 0 || action.x >= width ||
          !Number.isFinite(action.y) || action.y < 0 || action.y >= height)) throw invalid()
      const selector = action?.kind === 'locate' ? action.selector : action?.kind === 'click' ? action.expectedSelector : undefined
      if (selector !== undefined && (!selector.length || selector.length > 512)) throw invalid()
      let info: Awaited<ReturnType<typeof observe>>
      if (action?.kind === 'click') {
        // A hover can move controls after the last screenshot. Re-pick after
        // moving, then gate the actual button press on that current hit.
        const { x, y } = action
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        info = await observe('click', x, y)
        if (selector === undefined || info.target?.selector === selector) {
          await interact(send, action)
          info.title = (await observe()).title
        }
      } else if (action?.kind === 'pick') info = await observe('pick', action.x, action.y)
      else if (action?.kind === 'locate') info = await observe('locate', 0, 0, selector)
      else {
        if (action) await interact(send, action)
        info = await observe()
      }
      await settle()
      return { jpeg: await screenshot(), ...info, width, height, errors: Math.min(errors, 9999) }
  })

  async function probe<T>(executionContextId: number, functionDeclaration: string, ...args: unknown[]): Promise<T> {
    const result = await send('Runtime.callFunctionOn', { executionContextId, functionDeclaration,
      arguments: args.map(value => ({ value })), awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails || result.result?.value == null) throw new WorkspaceReadError('Visual inspection failed.')
    return result.result.value
  }
  const step = (selector: string, expected?: string) => exclusive(async () => {
    await settle()
    const { code, x, y } = await probe<Probe>(world, visualStep, selector, expected ?? null, null)
    if (code || expected !== undefined) return code
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) throw invalid()
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    const confirmed = await probe<Probe>(world, visualStep, selector, null, { x, y })
    if (confirmed.code) return 'covered' as const
    await interact(send, { kind: 'click', x, y })
    return undefined
  })
  const survey = (check?: VisualSpec['expect']) => exclusive(async () => {
    await settle()
    if (pixelsWorld === undefined) {
      const created = await send('Page.createIsolatedWorld', { frameId: holderId, worldName: 'ode-pixels' })
      if (!Number.isSafeInteger(created.executionContextId)) throw closed()
      pixelsWorld = created.executionContextId as number
    }
    const label = check && await probe<Probe>(world, visualStep, check.selector, check.text, null)
    const layout = await probe<Layout>(world, visualScan)
    const jpeg = await screenshot()
    const { pixels, ink } = await probe<{ pixels: number; ink: boolean }>(pixelsWorld, visualPixels, jpeg, layout.width, layout.height, label?.labelBox)
    if (!Number.isSafeInteger(pixels) || pixels < 0 || pixels > width * height) throw closed()
    if (check && (label?.code || !ink)) layout.issues.unshift({
      code: label?.code ?? 'missing', selector: check.selector,
      detail: label?.code ? 'Expected value was not stable at capture.' : 'No visible contrast in the expected text region.',
    })
    return { jpeg, pixels, errors, issues: layout.issues.map<VisualFinding>(issue => ({
      ...issue, selector: issue.selector && clean(issue.selector) === issue.selector ? issue.selector : undefined,
    })) }
  })
  return { frame, step, survey, close }
}
