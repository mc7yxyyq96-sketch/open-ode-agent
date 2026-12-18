import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { LiveAsset, LiveProject, LiveStack } from '../live-types'
import { isSecretFile } from '../permission/engine'
import { commandSpawnOptions, killCommandTree, sandboxedCommand, type SandboxPolicy } from '../sandbox'
import { redactSecrets } from '../secrets/redact'
import { checkBrowserText } from './work-browser'
import { sensitiveColumn, WorkspaceReadError } from './work-read'
import { validFrameworkStack } from './framework-discovery'

const HOST = '127.0.0.1'
const MAX_FILE = 1024 * 1024
const unavailable = () => new WorkspaceReadError('The isolated Node project is unavailable. Check the approved files, runtime and health endpoints.')
const safePath = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 512 &&
  !/[\\%?:#*<>"|\p{Cc}\p{Cf}]/u.test(s) && redactSecrets(s) === s &&
  s.split('/').every(p => p && p.trim() === p && !p.startsWith('.') && !p.endsWith('.') &&
    !/^(?:node_modules|private|secrets?|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p) &&
    !isSecretFile(p) && !sensitiveColumn(p))

export function validLiveStack(value: unknown): value is LiveStack {
  if (validFrameworkStack(value)) return true
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      !Object.keys(value).every(key => ['frontend', 'backend', 'files'].includes(key))) return false
  const { frontend, backend, files = [] } = value as LiveStack
  // The same paths are shown in command approvals. Keep those unambiguous
  // even though the actual launch uses argv without a shell.
  if (![frontend, backend].every(s => safePath(s) && /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*\.[mc]?js$/iu.test(s)) ||
      !Array.isArray(files) || files.length > 24 || Object.keys(files).length !== files.length ||
      !Array.from(files).every(s => safePath(s) && /\.(?:[mc]?js|json)$/i.test(s))) return false
  const all = [frontend, backend, ...files].map(s => s.normalize().toLowerCase())
  return new Set(all).size === all.length
}

/** Fixed equivalents of the host-owned launchers, for policy, hooks and audit.
 * No project script or renderer-supplied command is ever passed to a shell. */
export function liveStackCommands(stack: LiveStack): string[] {
  if (!stack.framework) return [stack.backend, stack.frontend].map(file => 'node ' + file)
  const result = []
  if (stack.backend) {
    const file = path.posix.basename(stack.backend, '.py')
    result.push('python -I -B -m uvicorn ' + file + ':' + stack.app + ' --host 127.0.0.1 --port 0 --app-dir ' + path.posix.dirname(stack.backend))
  }
  if (stack.frontend) {
    const root = path.posix.dirname(stack.frontend)
    if (stack.framework === 'next') result.push('next build ' + root + ' --webpack', 'next start ' + root + ' --hostname 127.0.0.1 --port 0')
    else result.push('vite build ' + root, 'vite preview ' + root + ' --host 127.0.0.1 --port 0')
  }
  return result
}

// Let each actual listener bind port zero. Reserving then releasing a port
// in the host would race outbound connections and other concurrent launches.
// Drain stdout without retaining/transmitting project logs. Only the short
// signed announcement emitted by the preload can choose a destination.
function boundPort(child: ChildProcess, peer: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const out = child.stdout!
    let tail = ''
    const finish = (port?: number) => {
      signal.removeEventListener('abort', cancel)
      out.off('data', receive)
      out.resume()
      if (port && port <= 65535) resolve(port)
      else reject(unavailable())
    }
    const cancel = () => finish()
    function receive(chunk: Buffer) {
      const text = tail + chunk.toString('latin1')
      const m = /\0ode:(\d{1,5}):([0-9a-f]{64})\0/.exec(text)
      if (m && createHmac('sha256', peer).update('port:' + m[1]).digest('hex') === m[2]) return finish(Number(m[1]))
      tail = text.slice(-80)
    }
    out.on('data', receive)
    out.once('error', cancel)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

// This preload prevents accidental wildcard listeners and outgoing TCP
// connections to unrelated services. These JS guards are not an OS sandbox.
// The services are approved project code, never untrusted browser scripts.
// Closing the host pipe also stops services if the host exits unexpectedly.
const bootstrap = String.raw`
const net = require('node:net')
const http = require('node:http')
const { createHmac } = require('node:crypto')
const { writeSync } = require('node:fs')
const {HOST, API_PORT, OPENODE_PEER} = process.env
delete process.env.OPENODE_PEER
let bound
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function(first, ...args) {
  const opts = typeof first === 'object' ? first : {port:first}
  if (bound || Number(opts.port) !== 0) throw Error('Unexpected listener')
  bound = true
  const cb = args.at(-1)
  this.prependOnceListener('listening', () => {
    const port = String(this.address().port)
    process.env.PORT = port
    const signature = createHmac('sha256', OPENODE_PEER).update('port:' + port).digest('hex')
    writeSync(1, '\0ode:' + port + ':' + signature + '\0')
  })
  return listen.call(this, {host:HOST, port:0, exclusive:true}, ...(typeof cb === 'function' ? [cb] : []))
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const opts = typeof first === 'object' ? first : {host:args[1], port:first}
  if (!API_PORT || opts.path || opts.host !== HOST || Number(opts.port) !== Number(API_PORT)) throw Error('Unexpected server address')
  return connect.apply(this,args)
}
const emit = http.Server.prototype.emit
http.Server.prototype.emit = function(event,...args) {
  if (event === 'request') {
    const [req,res] = args
    if (req.method !== 'GET' || req.headers.host !== HOST + ':' + req.socket.localPort) {
      res.writeHead(403).end()
      return true
    }
    // A matching header is required for every asset, even on a reused port.
    const nonce = req.headers['x-openode-request']
    if (typeof nonce === 'string' && /^[0-9a-f]{48}$/.test(nonce)) {
      delete req.headers['x-openode-request']
      res.setHeader('X-OpenOde-Peer', createHmac('sha256', OPENODE_PEER).update(nonce).digest('hex'))
    }
  }
  return emit.call(this,event,...args)
}
process.stdin.on('end', () => process.exit(0)).resume()
`

type Service = { port: number; ready: string; peer: string }
type Reply = { bytes: Buffer; mime: string }
function request(service: Service, url: string, signal: AbortSignal, health = false): Promise<Reply> {
  // No proxy, ambient cookies, forwarding of browser headers or redirect
  // following. Only the request path is derived from the page.
  return new Promise((resolve, reject) => {
    const nonce = randomBytes(24).toString('hex')
    const expected = createHmac('sha256', service.peer).update(nonce).digest('hex')
    const req = get({
      host: HOST, family: 4, port: service.port, path: url, agent: false, maxHeaderSize: 8192,
      headers: { 'x-openode-request': nonce },
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    }, res => {
      const limit = health ? 4096 : MAX_FILE
      const fail = () => { reject(unavailable()); res.destroy() }
      res.on('error', fail)
      if (res.statusCode !== 200 || res.headers['x-openode-peer'] !== expected ||
          (health && res.headers['x-openode-ready'] !== service.ready) ||
          Number(res.headers['content-length']) > limit || res.headers['content-encoding']) return fail()
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (bytes: Buffer) => {
        size += bytes.length
        if (size > limit) return fail()
        chunks.push(bytes)
      })
      res.on('end', () => {
        if (!res.complete || signal.aborted) return fail()
        const mime = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
        resolve({ mime, bytes: Buffer.concat(chunks) })
      })
    })
    req.on('error', reject)
    req.on('upgrade', (_, socket) => { socket.destroy(); reject(unavailable()) })
  })
}

function launch(dir: string, file: string, service: Service, api: Service | undefined, sandbox: SandboxPolicy | undefined) {
  const env: NodeJS.ProcessEnv = {
    HOST, PORT: String(service.port), OPENODE_READY_TOKEN: service.ready, OPENODE_PEER: service.peer,
    ...(api && { API_PORT: String(api.port), API_ORIGIN: 'http://' + HOST + ':' + api.port }),
    HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8', ELECTRON_RUN_AS_NODE: '1',
    ...(process.platform === 'win32' && { SystemRoot: 'C:\\Windows', USERPROFILE: dir, TMP: dir, TEMP: dir }),
  }
  // The service gets no parent's command line, PATH, provider keys, writable
  // files, worker threads, child processes or native add-ons.
  const args = ['--permission', '--allow-fs-read=' + dir, '--no-addons', '--max-old-space-size=128',
    '--require', path.join(dir, '.openode.cjs'), '--', path.join(dir, file)]
  let exe = process.execPath
  if (sandbox && sandbox.mode !== 'full') {
    // Keep the platform wrapper and all its restrictions. Replace only
    // its fixed shell suffix with a direct executable and argument vector.
    const wrapped = sandboxedCommand('', { mode: 'read-only', network: true, writableRoots: [] }, { cwd: dir, shell: exe, env })
    if (wrapped.args.at(-3) !== exe || wrapped.args.at(-2) !== '-c' || wrapped.args.at(-1) !== '') throw unavailable()
    exe = wrapped.file
    args.unshift(...wrapped.args.slice(0, -3))
  }
  return spawn(exe, args, { env, cwd: dir, ...commandSpawnOptions(), shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
}

function address(input: string) {
  if (!input.startsWith('/') || input.length > 4096 || /[\\#\p{Cc}\p{Cf}]/u.test(input)) return
  const raw = input.slice(1).split('?')[0]!
  if (/%(?:2f|5c)/i.test(raw)) return
  const name = decodeURIComponent(raw)
  if (!safePath(name)) return
  return { name, api: name.startsWith('api/') }
}

/** Launch one approved, disposable project pair from an in-memory snapshot.
 * The caller owns the lifetime and must authorize execution separately. */
export async function startLiveStack(project: LiveProject, stack: LiveStack, signal?: AbortSignal, sandbox?: SandboxPolicy) {
  signal?.throwIfAborted()
  if (sandbox && !sandbox.network) throw new WorkspaceReadError('The current sandbox prohibits a local server pair.')
  if (!validLiveStack(stack) || stack.framework || !safePath(project.entry) || !project.assets.has(project.entry) || project.assets.size > 96) throw unavailable()
  if (project.stack && !isDeepStrictEqual(project.stack, stack)) throw unavailable()
  const { frontend, backend, files = [] } = stack
  const privateFiles = new Set([frontend, backend, ...files])
  if (![...privateFiles].every(f => project.assets.has(f)) || privateFiles.has(project.entry)) throw unavailable()
  const prefix = project.entry.slice(0, project.entry.lastIndexOf('/') + 1)
  const snapshot = new Map<string, LiveAsset>()
  let total = 0
  for (const [file, { bytes, mime }] of project.assets) {
    total += bytes.length
    if (!safePath(file) || bytes.length > MAX_FILE || total > MAX_FILE * 8) throw unavailable()
    snapshot.set(file, { bytes: Buffer.from(bytes), mime })
  }
  if (!await project.current()) throw unavailable()
  const temp = await realpath(os.tmpdir())
  if (/[*,]/.test(temp)) throw unavailable()
  const dir = await mkdtemp(path.join(temp, 'ode-stack-'))
  const controller = new AbortController()
  const stop = controller.signal
  const children: ChildProcess[] = []
  const exits: Promise<void>[] = []
  let closing: Promise<void> | undefined
  const abort = () => { void close().catch(() => undefined) }
  function close() {
    if (closing) return closing
    signal?.removeEventListener('abort', abort)
    stop.removeEventListener('abort', abort)
    controller.abort()
    for (const child of children) killCommandTree(child)
    closing = Promise.all(exits).then(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }))
    return closing
  }

  const ready = AbortSignal.any([stop, AbortSignal.timeout(12_000)])
  async function start(file: string, api?: Service) {
    const service = { port: 0, ready: randomBytes(24).toString('hex'), peer: randomBytes(24).toString('hex') }
    if (!await project.current()) throw unavailable()
    ready.throwIfAborted()
    const child = launch(dir, file, service, api, sandbox)
    children.push(child)
    exits.push(new Promise<void>(resolve => {
      const ended = () => { resolve(); controller.abort() }
      child.once('error', ended)
      child.once('exit', ended)
    }))
    service.port = await boundPort(child, service.peer, ready)
    ready.throwIfAborted()
    await request(service, '/health', ready, true)
    ready.throwIfAborted()
    return service
  }

  try {
    await writeFile(path.join(dir, '.openode.cjs'), bootstrap, { flag: 'wx', mode: 0o600 })
    for (const [file, asset] of snapshot) {
      signal?.throwIfAborted()
      const dst = path.join(dir, file)
      await mkdir(path.dirname(dst), { recursive: true, mode: 0o700 })
      await writeFile(dst, asset.bytes, { flag: 'wx', mode: 0o600 })
    }
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    stop.addEventListener('abort', abort, { once: true })
    const api = await start(backend)
    const web = await start(frontend, api)
    if (!await project.current()) throw unavailable()
    ready.throwIfAborted()
    let pending = 0
    let budget = 64 * MAX_FILE
    async function read(input: string): Promise<LiveAsset | undefined> {
      if (stop.aborted || pending >= 32 || budget <= 0) return
      pending++
      try {
        const target = address(input)
        if (!target) return
        const file = prefix + target.name
        const asset = snapshot.get(file)
        if (!target.api && (!asset || privateFiles.has(file) || asset.mime === 'application/octet-stream')) return
        const response = await request(target.api ? api : web, input, stop)
        budget -= response.bytes.length
        if (stop.aborted || budget < 0) return
        const { bytes, mime } = response
        if (target.api && !['application/json', 'text/plain'].includes(mime)) return
        const type = target.api ? mime : asset!.mime
        if (!target.api && mime && mime !== type &&
            !(type === 'text/javascript' && mime === 'application/javascript')) return
        if (type.startsWith('text/') || type === 'application/json' || type === 'image/svg+xml') {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          if ([web, api].some(s => text.includes(s.ready) || text.includes(s.peer))) return
          checkBrowserText(text)
        }
        return { bytes, mime: type }
      } catch { return }
      finally { pending-- }
    }
    const alive = () => !stop.aborted && children.every(child =>
      child.exitCode === null && child.signalCode === null && !child.killed)
    return { read, close, alive }
  } catch {
    await close()
    signal?.throwIfAborted()
    throw unavailable()
  }
}
