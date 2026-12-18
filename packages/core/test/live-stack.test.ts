import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import type { LiveAsset, LiveProject, LiveStack } from '../src/live-types'
import { startLiveStack, validLiveStack } from '../src/tools/live-stack'
import { inspectVisualProject, loadVisualProject } from '../src/tools/visual-project'

const config: LiveStack = { frontend: 'web.mjs', backend: 'node/api.cjs', files: ['node/state.json'] }
const health = "if(req.url==='/health')return res.setHeader('X-OpenOde-Ready',process.env.OPENODE_READY_TOKEN).end('ok')"
const backend = [
  "const server = require('node:http').createServer((req, res) => {",
  health,
  "if(req.url==='/api/redirect') return res.writeHead(302,{Location:'/api/counter'}).end()",
  "if(req.url==='/api/private') return res.setHeader('Content-Type','text/plain').end(process.env.OPENODE_READY_TOKEN)",
  "if(req.url==='/api/thick') return res.setHeader('Content-Type','text/plain').end('x'.repeat(1048577))",
  "if(req.url==='/api/html') return res.setHeader('Content-Type','text/html').end('<script>bad</script>')",
  "if(req.url==='/api/wait') return",
  "if(req.url==='/api/stop') return process.exit(0)",
  "if(req.url==='/api/counter') count++",
  "res.setHeader('Content-Type','application/json; charset=utf-8')",
  "const permission = key => process.permission.has(key)",
  "const info = { project:require('./state.json').name, pid:process.pid, port:+process.env.PORT, url:req.url, count, dir:process.cwd(),",
  "  inherited:!!(process.env.NODE_OPTIONS || process.env.PATH || process.env.OPENODE_OUTSIDE || process.env.API_PORT),",
  "  child:permission('child'), worker:permission('worker'), write:permission('fs.write'), outside:process.permission.has('fs.read',require('node:path').resolve('..')) }",
  "res.end(JSON.stringify(info))",
  "})",
  "let count = 0",
  "server.listen(Number(process.env.PORT), process.env.HOST)",
].join('\n')
const frontend = [
  "import { createServer } from 'node:http'",
  "import { readFileSync } from 'node:fs'",
  "const state = await fetch(process.env.API_ORIGIN + '/api/start').then(r=>r.json())",
  "if (Number(process.env.API_PORT) !== state.port) process.exit(1)",
  "createServer((req, res) => {",
  health,
  "if(req.url.startsWith('/app.js'))return res.setHeader('Content-Type','application/javascript').end(readFileSync('site/app.js'))",
  "res.setHeader('Content-Type','text/html; charset=utf-8').end(readFileSync('site/index.html','utf8')+'|'+state.project+'|'+process.env.PORT)",
  "}).listen({port:Number(process.env.PORT), host:process.env.HOST})",
].join('\n')

const asset = (data: string, mime = 'application/octet-stream'): LiveAsset => ({ bytes: Buffer.from(data), mime })
function project(name = '山', back = backend, web = frontend): LiveProject {
  return {
    entry: 'site/index.html', digest: 'a'.repeat(64), current: async () => true, stack: config,
    assets: new Map([
      ['site/index.html', asset('<title>' + name + '</title>', 'text/html')],
      ['site/app.js', asset("display('mountains')", 'text/javascript')],
      ['web.mjs', asset(web)], ['node/api.cjs', asset(back)], ['node/state.json', asset(JSON.stringify({ name }))],
    ]),
  }
}
async function portAvailable(port: number) {
  await new Promise<void>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()))
  })
}
const json = async (r: Awaited<ReturnType<typeof startLiveStack>>, route: string) =>
  JSON.parse((await r.read(route))!.bytes.toString())

describe('approved per-fold project servers', () => {
  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('executes the rendered button against the live backend in both real viewports', async () => {
    // The quote finishes after the old fixed-duration capture retries.
    const slow = backend.replace('res.end(JSON.stringify(info))',
      "if(req.url==='/api/data')setTimeout(()=>res.end(JSON.stringify(info)),700);else res.end(JSON.stringify(info))")
    const source = project('青松', slow)
    source.assets.set('site/index.html', asset([
      '<!doctype html><meta charset="utf-8"><button id="run">查看试样</button><h1 id="result">等待</h1>',
      '<script src="./app.js"></script>',
    ].join(''), 'text/html'))
    source.assets.set('site/app.js', asset([
      "document.getElementById('run').onclick = async () => {",
      "  const state = await fetch('/api/data').then(res => res.json())",
      "  document.getElementById('result').textContent = state.project",
      "}",
    ].join('\n'), 'text/javascript'))
    const spec = { entry: source.entry, stack: config, clicks: ['#run'], expect: { selector: '#result', text: '青松' } }
    const snapshot = await loadVisualProject(process.cwd(), spec, () => true, async key => source.assets.get(key)!.bytes)
    const result = await inspectVisualProject(process.cwd(), snapshot, spec)
    expect(result).toMatchObject({ passed: true, digest: snapshot.digest, screens: [
      { width: 1024, steps: 1, issues: [] },
      { width: 390, steps: 1, issues: [] },
    ] })
  }, 40_000)

  it('accepts only explicit scripts and a short, non-overlapping list of safe JS/JSON dependencies', () => {
    expect(validLiveStack(config)).toBe(true)
    expect(validLiveStack({ frontend: '站点/网页.js', backend: '应用.cjs', files: ['package.json'] })).toBe(true)
    for (const file of ['', '../f.js', '.env.js', 'sub//a.js', 'api.js --help', '/a.js', 'private/f.mjs',
      '-eval.js', 'a&b.js', 'a b.js', 'a;b.js', 'a$(pwd).js',
      'node_modules/site/boot.js', 'c:/f.js', 'dir\\f.mjs', 'token.json', 'password.js', 'secret/f.js', 'f.bat',
      'f\r.js', 'f.mjs?x=1', 'coN.js', 'backend.JSON']) expect(validLiveStack({ ...config, backend: file })).toBe(false)
    for (const data of [null, {}, { ...config, env: {} }, { ...config, backend: 'WEB.mjs' }, { ...config, files: ['WEB.mjs'] },
      { ...config, files: ['credentials.json'] }, { ...config, files: ['a.js', 'a.js'] }, { ...config, files: new Array(2) },
      { ...config, files: Array.from({ length: 25 }, (_, i) => i + '.cjs') }]) expect(validLiveStack(data)).toBe(false)
  })

  it('starts two independent backend-first pairs on loopback and releases all four ports and snapshots', async () => {
    const pairs = await Promise.all(['雪', '月'].map(name => startLiveStack(project(name), config)))
    const ports = new Set<number>()
    const dirs = new Set<string>()
    try {
      for (const [i, name] of ['雪', '月'].entries()) {
        const pair = pairs[i]!
        expect(pair.alive()).toBe(true)
        const state = await json(pair, '/api/counter')
        expect(state).toMatchObject({ project: name, count: 1, inherited: false, child: false, worker: false, write: false, outside: false })
        expect(state.dir).not.toBe(process.cwd())
        expect(existsSync(state.dir)).toBe(true)
        dirs.add(state.dir)
        ports.add(state.port)
        const html = await pair.read('/index.html')
        expect(html?.mime).toBe('text/html')
        const [title, remote, port] = html!.bytes.toString().split('|')
        expect(title).toBe('<title>' + name + '</title>')
        expect(remote).toBe(name)
        ports.add(Number(port))
        expect((await pair.read('/app.js?b=1'))?.bytes.toString()).toBe("display('mountains')")
        expect((await json(pair, '/api/data?mode=view')).url).toBe('/api/data?mode=view')
      }
      expect(ports.size).toBe(4)
      expect(dirs.size).toBe(2)
    } finally { await Promise.all(pairs.map(pair => pair.close())) }
    expect(pairs.every(pair => !pair.alive())).toBe(true)
    for (const port of ports) await portAvailable(port)
    for (const dir of dirs) expect(existsSync(dir)).toBe(false)
  }, 30_000)

  it('blocks alternate origins, private files, aliases, oversized data, bad media types and redirects without replaying a GET', async () => {
    const pair = await startLiveStack(project(), config)
    try {
      for (const url of ['http://127.0.0.1/api/counter', '//api/counter', '/api/%2e%2e/t', '/api//test',
        '/api/a%2fb', '/api/a%5cb', '/api/b#h', '/.openode.cjs', '/..%2Fweb.mjs', '/app.js%00', '/node/api.cjs',
        '/api/html', '/api/thick', '/api/private', '/api/redirect', '/unknown.css', '/api/a\r\nhost:b']) {
        expect(await pair.read(url), url).toBeUndefined()
      }
      expect((await json(pair, '/api/counter')).count).toBe(1)
    } finally { await pair.close() }
  }, 20_000)

  it('fails closed before startup for stale snapshots, missing assets, sandbox network denial or mismatched launchers', async () => {
    const p = project()
    await expect(startLiveStack(p, config, undefined, { mode: 'workspace-write', network: false, writableRoots: [] })).rejects.toThrow(/sandbox/)
    await expect(startLiveStack(p, { ...config, files: [] })).rejects.toThrow()
    await expect(startLiveStack({ ...p, current: async () => false }, config)).rejects.toThrow()
    p.assets.set('../bad.txt', asset('bad'))
    await expect(startLiveStack(p, config)).rejects.toThrow()
    p.assets.delete('../bad.txt')
    p.assets.delete('node/state.json')
    await expect(startLiveStack(p, config)).rejects.toThrow()
  })

  it('stops after a failed or unauthenticated health check and does not substitute a static preview', async () => {
    await expect(startLiveStack(project('云', backend.replace('process.env.OPENODE_READY_TOKEN', "'wrong'")), config)).rejects.toThrow(/unavailable/)
    await expect(startLiveStack(project('云', backend, 'process.exit(2)'), config)).rejects.toThrow(/unavailable/)
  }, 20_000)

  it('cancels a pending startup and an in-flight request, and can be closed more than once', async () => {
    await expect(startLiveStack(project(), config, AbortSignal.abort())).rejects.toThrow()
    const pending = new AbortController()
    const launch = startLiveStack(project('云', 'setInterval(()=>{},1000)'), config, pending.signal)
    setTimeout(() => pending.abort(), 180)
    await expect(launch).rejects.toMatchObject({ name: 'AbortError' })
    const abort = new AbortController()
    const pair = await startLiveStack(project(), config, abort.signal)
    const state = await json(pair, '/api/info')
    const read = pair.read('/api/wait')
    await delay(60)
    abort.abort()
    expect(pair.alive()).toBe(false)
    expect(await read).toBeUndefined()
    await Promise.all([pair.close(), pair.close()])
    expect(existsSync(state.dir)).toBe(false)
    expect(await pair.read('/index.html')).toBeUndefined()
    await portAvailable(state.port)
  }, 20_000)

  it('shuts down the peer when a running service exits', async () => {
    const pair = await startLiveStack(project(), config)
    const info = await json(pair, '/api/state')
    try {
      expect(await pair.read('/api/stop')).toBeUndefined()
      for (let i = 0; i < 100 && existsSync(info.dir); ++i) await delay(25)
      expect(pair.alive()).toBe(false)
      expect(existsSync(info.dir)).toBe(false)
      expect(await pair.read('/index.html')).toBeUndefined()
    } finally { await pair.close() }
  }, 20_000)
})
