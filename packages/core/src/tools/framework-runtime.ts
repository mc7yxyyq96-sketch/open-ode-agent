import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { findOnPath } from '../git/path-lookup'
import type { LiveAsset, LiveProject, LiveStack } from '../live-types'
import { commandSpawnOptions, killCommandTree, sandboxedCommand, type SandboxPolicy } from '../sandbox'
import { redactReply } from '../secrets/redact-kinds'
import { frameworkEntry, matchesFrameworkSource } from './framework-discovery'
import { checkBrowserText } from './work-browser'
import { WorkspaceReadError } from './work-read'

const host = '127.0.0.1'
const MiB = 1024 * 1024
const unavailable = () => new WorkspaceReadError('Could not start the approved framework. Check local dependencies, entry points and sandbox permissions.')
type Peer = { port: number; key: string }

// Next's compiler can attempt to fetch missing binaries. Remove package
// managers from PATH and fence ordinary Node TCP clients, including workers.
// Framework and dependency code still requires the user's explicit trust.
const localOnly = String.raw`
const net = require('node:net')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const opts = typeof first === 'object' ? first : {host:args[1]}
  if (!opts.path && !['127.0.0.1','::1','localhost'].includes(opts.host)) throw Error('Local requests only')
  return connect.apply(this, args)
}
`

// Use framework APIs on the port actually allocated by the OS. A fresh
// per-request challenge identifies our process on every read. No terminal
// output, scripts in package.json or chosen free-port guesses are involved.
const frontend = String.raw`
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { writeSync } from 'node:fs'
import { createRequire } from 'node:module'

const key = process.env.ODE_PEER, apiKey = process.env.ODE_API_KEY
delete process.env.ODE_PEER
delete process.env.ODE_API_KEY
const sign = (key, input) => createHmac('sha256', key).update(input).digest('hex')
process.stdin.on('end', () => {
  // The host may have exited during a build. Retire child workers too.
  if (process.platform !== 'win32') {
    try { process.kill(-process.pid, 'SIGKILL') } catch {}
  }
  process.exit(0)
}).resume()
const gate = (req, res, next) => {
  const nonce = req.headers['x-ode-nonce']
  if (req.method !== 'GET' || typeof nonce !== 'string' || req.headers['x-ode-proof'] !== sign(key, 'get:' + nonce)) {
    res.writeHead(403).end()
    return
  }
  delete req.headers['x-ode-nonce']
  delete req.headers['x-ode-proof']
  res.setHeader('x-ode-response', sign(key, nonce))
  next()
}
let port
if (apiKey) {
  // Authenticated server-side GETs, without carrying credentials on redirects.
  const fetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).origin !== process.env.API_ORIGIN) return fetch(input, init)
    const request = new Request(input, init)
    const n = randomBytes(24).toString('hex')
    request.headers.set('x-ode-nonce', n)
    request.headers.set('x-ode-proof', sign(apiKey, 'get:' + n))
    return fetch(request, {redirect: 'error'})
  }
}
if (process.argv[2] === 'vite') {
  const vite = await import('vite')
  const build = {outDir: '.ode-dist', emptyOutDir: false, sourcemap: false, watch: null}
  await vite.build({root: process.cwd(), mode: 'production', cacheDir: '.ode-preview-cache', build})
  // Load project plugins during the build only. Preview is always served by
  // Vite's own preview middleware, without a project-supplied proxy or host.
  const app = await vite.preview({
    root: process.cwd(), configFile: false, build,
    preview: {host: '127.0.0.1', port: 0, strictPort: true, open: false, cors: false},
    plugins: [{name: 'ode-preview', configurePreviewServer(server) {server.middlewares.use(gate)}}],
  })
  port = app.httpServer.address().port
} else {
  const require = createRequire(import.meta.url)
  const fromNext = createRequire(require.resolve('next/package.json'))
  const variant = process.platform === 'linux' ?
    (process.report.getReport().header.glibcVersionRuntime ? '-gnu' : '-musl') :
    process.platform === 'win32' ? '-msvc' : ''
  // Fail before Next's fallback downloader runs on unsupported installations.
  fromNext.resolve('@next/swc-' + process.platform + '-' + process.arch + variant)
  const cli = require.resolve('next/dist/bin/next')
  const version = parseInt(require('next/package.json').version)
  const args = [cli, 'build', ...(version >= 16 ? ['--webpack'] : [])]
  await new Promise((resolve, reject) => {
    const command = spawn(process.execPath, args, {stdio: 'ignore', shell: false, windowsHide: true})
    command.once('error', reject)
    command.once('close', code => code === 0 ? resolve() : reject(Error('Next build failed')))
  })
  const next = require('next')
  let handler
  const server = createServer((req, res) => gate(req, res, () => handler(req, res)))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  const app = next({dev: false, dir: process.cwd(), hostname: '127.0.0.1', port, httpServer: server})
  await app.prepare()
  handler = app.getRequestHandler()
}
writeSync(1, '\0ode:' + port + ':' + sign(key, 'port:' + port) + '\0')
`

// Import the interpreter's installed dependencies before adding the snapshot
// to sys.path. A missing root route is valid for an API-only application.
const backend = String.raw`
import hashlib, hmac, importlib, os, sys, threading

# Avoid accidental calls to external systems in application startup hooks.
# A Python audit hook, like the JS guards, is not a security boundary.
def local_only(event, args):
    if event in ('socket.connect', 'socket.bind'):
        address = args[1]
        if not isinstance(address, tuple) or address[0] not in ('127.0.0.1', '::1', 'localhost'):
            raise PermissionError('Local requests only')
sys.addaudithook(local_only)
import uvicorn
from fastapi import FastAPI

key = os.environ.pop('ODE_PEER').encode()
def sign(data):
    return hmac.new(key, data, hashlib.sha256).hexdigest().encode()
def watch():
    while sys.stdin.buffer.read(1):
        pass
    os._exit(0)
threading.Thread(target=watch, daemon=True).start()
sys.path.insert(0, os.getcwd())
app = getattr(importlib.import_module(sys.argv[1]), sys.argv[2])
if not isinstance(app, FastAPI):
    raise ValueError('not FastAPI')

async def gateway(scope, receive, send):
    if scope['type'] == 'lifespan':
        return await app(scope, receive, send)
    headers = dict(scope['headers'])
    nonce = headers.get(b'x-ode-nonce', b'')
    if scope['method'] != 'GET' or not hmac.compare_digest(headers.get(b'x-ode-proof', b''), sign(b'get:' + nonce)):
        await send({'type':'http.response.start','status':403,'headers':[]})
        return await send({'type':'http.response.body','body':b''})
    scope['headers'] = [(k,v) for k,v in scope['headers'] if not k.startswith(b'x-ode-')]
    async def reply(message):
        if message['type'] == 'http.response.start':
            message['headers'] = list(message.get('headers', [])) + [(b'x-ode-response', sign(nonce))]
        await send(message)
    await app(scope, receive, reply)

class Preview(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started:
            port = str(self.servers[0].sockets[0].getsockname()[1]).encode()
            os.write(1, b'\0ode:' + port + b':' + sign(b'port:' + port) + b'\0')
config = uvicorn.Config(gateway, host='127.0.0.1', port=0, ws='none', access_log=False, proxy_headers=False, log_config=None)
Preview(config).run()
`

function announce(child: ChildProcess, key: string, signal: AbortSignal): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const stream = child.stdout!
    let tail = ''
    const cancel = () => done()
    function done(port?: number) {
      signal.removeEventListener('abort', cancel)
      stream.off('data', receive)
      stream.resume()
      if (port && port <= 65535) resolve({ port, key })
      else reject(unavailable())
    }
    function receive(bytes: Buffer) {
      const text = tail + bytes.toString('latin1')
      for (const [, port, proof] of text.matchAll(/\0ode:(\d{1,5}):([a-f0-9]{64})\0/g)) {
        if (createHmac('sha256', key).update('port:' + port).digest('hex') === proof) return done(Number(port))
      }
      tail = text.slice(-80)
    }
    stream.on('data', receive)
    stream.once('error', cancel)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

function request(peer: Peer, url: string, signal: AbortSignal, initial = false): Promise<LiveAsset> {
  return new Promise((resolve, reject) => {
    const nonce = randomBytes(24).toString('hex')
    const sign = (value: string) => createHmac('sha256', peer.key).update(value).digest('hex')
    const req = get({
      host, family: 4, port: peer.port, path: url, agent: false, maxHeaderSize: 16384,
      headers: { 'x-ode-nonce': nonce, 'x-ode-proof': sign('get:' + nonce), 'accept-encoding': 'identity' },
      signal: initial ? signal : AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    }, res => {
      const fail = () => { reject(unavailable()); res.destroy() }
      res.on('error', fail)
      if (res.statusCode !== 200 || res.headers['x-ode-response'] !== sign(nonce) ||
          Number(res.headers['content-length']) > 8 * MiB || res.headers['content-encoding']) return fail()
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (bytes: Buffer) => {
        size += bytes.length
        if (size > 8 * MiB) return fail()
        chunks.push(bytes)
      })
      res.on('end', () => {
        if (!res.complete || signal.aborted) return fail()
        const mime = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
        resolve({ bytes: Buffer.concat(chunks), mime })
      })
    })
    req.on('error', reject)
    req.on('upgrade', (_, socket) => { socket.destroy(); reject(unavailable()) })
  })
}

// Resolve installed packages relative to the project that owns the worktree.
// Keep generated .vite, .cache, .bin and Next build directories private.
function ancestors(root: string, sub: string) {
  const dirs = []
  for (let dir = path.resolve(root, sub); ; dir = path.dirname(dir)) {
    const rel = path.relative(root, dir)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw unavailable()
    // A file list may come from a committed branch while dependencies
    // come from the original checkout. Never follow a replaced source
    // directory outside that checkout during dependency discovery.
    if (existsSync(dir) && realpathSync(dir) !== dir) throw unavailable()
    dirs.push(dir)
    if (!rel) return dirs
  }
}

async function linkModules(dirs: string[], cwd: string, framework: string) {
  const dest = path.join(cwd, 'node_modules')
  await mkdir(dest)
  const linked = new Set<string>()
  for (const dir of dirs) {
    const modules = path.join(dir, 'node_modules')
    if (!existsSync(modules)) continue
    for (const entry of await readdir(modules, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || linked.has(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) continue
      if (linked.size >= 8192) throw unavailable()
      await symlink(path.join(modules, entry.name), path.join(dest, entry.name), 'junction')
      linked.add(entry.name)
    }
  }
  if (!linked.has(framework) || !existsSync(path.join(dest, framework, 'package.json'))) throw unavailable()
}

function interpreter(dirs: string[]) {
  const win = process.platform === 'win32'
  const python = win ? 'python.exe' : 'python3'
  for (const dir of dirs) {
    const exe = path.join(dir, '.venv', win ? 'Scripts' : 'bin', win ? python : 'python')
    if (existsSync(exe)) {
      if (realpathSync(path.dirname(exe)) !== path.dirname(exe)) throw unavailable()
      return exe
    }
  }
  const exe = findOnPath(python) ?? findOnPath('python')
  if (!exe) throw unavailable()
  return exe
}

function safeFile(file: string) {
  return file.length <= 512 && !/[\\:%?#\p{Cc}\p{Cf}]/u.test(file) &&
    file.split('/').every(part => !!part && !part.startsWith('.') && !/^node_modules$/i.test(part))
}

function validRoute(input: string) {
  if (!input.startsWith('/') || input.length > 4096 || /[\\#\p{Cc}\p{Cf}]/u.test(input)) return false
  const raw = input.split('?')[0]!.slice(1)
  if (!raw) return true
  if (/%(?:25|2f|5c)/i.test(raw)) return false
  const name = decodeURIComponent(raw)
  if (/[\\:%?#\p{Cc}\p{Cf}]/u.test(name)) return false
  return name.split('/').every(s => s && !s.startsWith('.') &&
    !/^(?:node_modules|@fs|@id|@vite|__open-in-editor|__nextjs_launch-editor|package\.json|.*\.py|.*\.map)$/i.test(s))
}

/** Run approved framework code from its own source copy. Installed libraries,
 * configs and the Python environment must be trusted. Keep OS restrictions on. */
export async function startFrameworkStack(project: LiveProject, stack: LiveStack, signal?: AbortSignal, sandbox?: SandboxPolicy) {
  signal?.throwIfAborted()
  const root = project.frameworkRoot, { framework, frontend: manifest, backend: py, app } = stack
  if (!root || !path.isAbsolute(root) || !framework || (sandbox && !sandbox.network) ||
      !isDeepStrictEqual(project.stack, stack) || !project.assets.has(project.entry) ||
      !matchesFrameworkSource(stack, project.assets) || frameworkEntry(stack) !== project.entry ||
      !await project.current()) throw unavailable()
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ode-framework-'))
  const stop = new AbortController()
  const ready = AbortSignal.any([stop.signal, AbortSignal.timeout(90_000)])
  const children: ChildProcess[] = [], exits: Promise<void>[] = []
  let closing: Promise<void> | undefined
  const abort = () => { void close().catch(() => undefined) }
  function close() {
    if (closing) return closing
    signal?.removeEventListener('abort', abort)
    stop.abort()
    for (const child of children) killCommandTree(child)
    closing = Promise.all(exits).then(() => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }))
    return closing
  }

  async function run(cwd: string, file: string, args: string[], api?: Peer) {
    const key = randomBytes(32).toString('hex')
    const env: NodeJS.ProcessEnv = {
      HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8', PATH: path.join(dir, '.ode-no-bins'), ODE_PEER: key,
      NEXT_TELEMETRY_DISABLED: '1', NEXT_DISABLE_SWC_WASM: '1', NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
      CI: '1', NODE_ENV: 'production', CIRCLE_NODE_TOTAL: '2', RAYON_NUM_THREADS: '2',
      ...(file === process.execPath && { NODE_OPTIONS: '--require ' + JSON.stringify(path.join(cwd, '.ode-local.cjs')) }),
      ELECTRON_RUN_AS_NODE: '1', npm_config_offline: 'true',
      ...(api && { API_ORIGIN: 'http://' + host + ':' + api.port, API_PORT: String(api.port), ODE_API_KEY: api.key }),
      ...(process.platform === 'win32' && { SystemRoot: 'C:\\Windows', USERPROFILE: dir, TMP: dir, TEMP: dir }),
    }
    if (sandbox && sandbox.mode !== 'full') {
      const wrapped = sandboxedCommand('', { ...sandbox, writableRoots: [] }, { cwd: dir, chdir: cwd, shell: file, env })
      if (wrapped.args.at(-3) !== file || wrapped.args.at(-2) !== '-c' || wrapped.args.at(-1) !== '') throw unavailable()
      file = wrapped.file
      args.unshift(...wrapped.args.slice(0, -3))
    }
    if (!await project.current()) throw unavailable()
    ready.throwIfAborted()
    const child = spawn(file, args, { cwd, env, ...commandSpawnOptions(), shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    children.push(child)
    exits.push(new Promise<void>(resolve => {
      const ended = () => { resolve(); abort() }
      child.once('error', ended)
      child.once('exit', ended)
    }))
    return announce(child, key, ready)
  }
  try {
    let size = 0
    for (const [file, { bytes }] of project.assets) {
      signal?.throwIfAborted()
      size += bytes.length
      if (!safeFile(file) || bytes.length > MiB || size > 24 * MiB || project.assets.size > 512) throw unavailable()
      const dst = path.join(dir, file)
      await mkdir(path.dirname(dst), { recursive: true, mode: 0o700 })
      await writeFile(dst, bytes, { flag: 'wx', mode: 0o600 })
    }
    const webdir = path.join(dir, path.dirname(manifest))
    if (manifest) {
      await linkModules(ancestors(root, path.dirname(manifest)), webdir, framework)
      await writeFile(path.join(webdir, '.ode-local.cjs'), localOnly, { flag: 'wx', mode: 0o600 })
      await writeFile(path.join(webdir, '.ode-server.mjs'), frontend, { flag: 'wx', mode: 0o600 })
    }
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    let api: Peer | undefined
    if (py) {
      let base = path.posix.dirname(py)
      const parts = path.basename(py) === '__init__.py' ? [] : [path.basename(py, '.py')]
      while (base !== '.' && project.assets.has(path.posix.join(base, '__init__.py'))) {
        parts.unshift(path.basename(base))
        base = path.posix.dirname(base)
      }
      const python = interpreter(ancestors(root, path.dirname(py)))
      api = await run(path.join(dir, base), python, ['-I', '-B', '-c', backend, parts.join('.'), app!])
    }
    const web = manifest ? await run(webdir, process.execPath, ['.ode-server.mjs', framework], api) : undefined
    const main = web ?? api!
    let home = '/'
    let initial: LiveAsset | undefined = await request(main, home, ready, true).catch(() => undefined)
    if (!web && initial?.mime !== 'text/html') {
      const spec = await request(main, '/openapi.json', ready, true).catch(() => undefined)
      if (spec?.mime === 'application/json') {
        home = '/openapi.json'
        initial = spec
      } else if (initial?.mime !== 'application/json') throw unavailable()
    } else if (initial?.mime !== 'text/html') throw unavailable()
    if (!await project.current()) throw unavailable()
    ready.throwIfAborted()

    const alive = () => !stop.signal.aborted && children.every(c => c.exitCode === null && c.signalCode === null && !c.killed)
    let pending = 0, budget = 96 * MiB
    async function read(input: string): Promise<LiveAsset | undefined> {
      if (!alive() || pending >= 32 || budget <= 0) return
      pending++
      try {
        if (!validRoute(input)) return
        const target = api && input.startsWith('/api/') ? api : main
        const response = input === '/' && initial ? initial : await request(target, input === '/' ? home : input, stop.signal)
        if (input === '/') initial = undefined
        const { bytes, mime } = response
        budget -= bytes.length
        if (!alive() || budget < 0 || bytes.includes(main.key) || (api && bytes.includes(api.key))) return
        if (mime.startsWith('text/') || /(?:json|javascript|svg)/.test(mime)) {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          // Minifiers emit expressions such as token=getToken(). Check known
          // secret values and key formats here, without parsing JS as a shell.
          if (/^\/(?:_next\/static\/chunks|assets)\/.+\.m?js(?:\?|$)/i.test(input) && /javascript/.test(mime)) {
            if (redactReply(text) !== text) return
          } else checkBrowserText(text)
        }
        return response
      } catch { return }
      finally { pending-- }
    }
    return { read, close, alive }
  } catch {
    await close()
    signal?.throwIfAborted()
    throw unavailable()
  }
}
