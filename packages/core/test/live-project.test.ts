import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openLiveBrowser } from '../src/tools/live-browser'
import { listLiveEntries, loadLiveProject } from '../src/tools/live-project'
import { WorkspaceReadError } from '../src/tools/work-read'

let cwd: string
const at = (file: string) => path.join(cwd, file)
const put = (file: string, bytes: string | Buffer) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), bytes)
}
const allow = () => true
const load = (entry = 'index.html', read: (absolute: string) => boolean = allow) => loadLiveProject(cwd, entry, read)
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-live-project-')))
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

describe('live project discovery and static asset closure', () => {
  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('runs a nested Unicode page with actual local CSS and modules in Chromium', async () => {
    const base = 'dist/中文 页/'
    put(base + '示例 页面.html', '<!doctype html><title>预览</title><link rel="stylesheet" href="/资源/style.css?a=1">' +
      '<button id="btn">开始测试</button><script type="module" src="./资源/业务%20代码.js?v=1"></script>')
    put(base + '资源/style.css', 'button{width:180px;height:100px}')
    put(base + '资源/业务 代码.js', 'import { message } from "./业务.mjs?cache=1";document.title=message;' +
      'document.querySelector("button").onclick=()=>document.title="通过"')
    put(base + '资源/业务.mjs', 'export const message="中文预览已启动"')
    const project = await load((await listLiveEntries(cwd, allow))[0])
    const browser = await openLiveBrowser(cwd, project, { width: 800, height: 500 })
    try {
      expect(await browser.frame({ kind: 'pick', x: 22, y: 17 })).toMatchObject({
        title: '中文预览已启动', errors: 0,
        target: { selector: '#btn', tag: 'button', label: '开始测试', width: 180, height: 100 },
      })
      await browser.frame({ kind: 'click', x: 22, y: 17 })
      expect(await browser.frame()).toMatchObject({ title: '通过', errors: 0 })
    } finally { await browser.close() }
  }, 20_000)

  it('follows actual linked sources, module imports and CSS resources inside a nested web root', async () => {
    put('场地 页面/index.html', [
      '<!DOCTYPE html><link rel="stylesheet" href="/css/main.css?v=21">',
      '<style>.here{background:url("标志%20图.svg#one")}</style>',
      '<script type="module" src="js/engine.js"></script>',
      '<script type="module">import "./inline.mjs"</script><body>',
      '<img srcset="small.svg 1x, large.svg 2x" src="small.svg">',
      '<script src="https://cdn.invalid/ignored.js"></script>',
      '<img src="data:image/svg+xml;base64,abc"><a href="ignored.html">Next</a>',
    ].join(''))
    put('场地 页面/css/main.css', '@import "./typography.css"; @import url(../colors.css); /* url(unused.svg) */')
    put('场地 页面/css/typography.css', '@font-face{src:url(../fonts/base.woff2) format("woff2")}')
    put('场地 页面/colors.css', 'body{color:black; background:url(/small.svg)}')
    put('场地 页面/fonts/base.woff2', Buffer.from('wOF2fake'))
    put('场地 页面/标志 图.svg', '<svg><use href="#one"/></svg>')
    put('场地 页面/small.svg', '<svg/>')
    put('场地 页面/large.svg', '<svg/>')
    put('场地 页面/inline.mjs', 'export {}')
    put('场地 页面/js/engine.js', [
      '// import "../ghost.js"', 'const x = \'import "./fake.js"\'',
      'import "./state.js?version=2"; export * from "../utils.js"',
      'const later = import("./lazy.mjs"); import("./" + name)',
    ].join('\n'))
    put('场地 页面/js/state.js', 'import "./engine.js"')
    put('场地 页面/js/lazy.mjs', 'export const name = "late"')
    put('场地 页面/utils.js', 'export {}')
    put('场地 页面/unused.js', 'throw Error("not linked")')
    put('场地 页面/ignored.html', 'unused')
    const project = await load('场地 页面/index.html')
    const files = [...project.assets.keys()].sort()
    expect(files).toEqual([
      'index.html', 'css/main.css', 'css/typography.css', 'colors.css', 'fonts/base.woff2',
      '标志 图.svg', 'small.svg', 'large.svg', 'inline.mjs', 'js/engine.js', 'js/state.js', 'js/lazy.mjs', 'utils.js',
    ].map(name => '场地 页面/' + name).sort())
    expect(project.assets.get('场地 页面/标志 图.svg')?.mime).toBe('image/svg+xml')
    expect(project.assets.get('场地 页面/js/lazy.mjs')?.mime).toBe('text/javascript')
    expect(project.assets.get('场地 页面/index.html')?.mime).toBe('text/html')
    expect(project.assets.get('场地 页面/fonts/base.woff2')?.mime).toBe('font/woff2')
    expect(await project.current()).toBe(true)
  })

  it('does not include external URLs, requests made at runtime or non-asset documents', async () => {
    put('index.html', [
      '<img src="//example.org/pixel.png"><img src="data:image/gif;base64,Xg==">',
      '<script>fetch("account.html"); import(name); new Image().src = "unused.svg";</script>',
      '<link rel="stylesheet" href="file:///etc/hosts"><link rel="canonical" href="other.html">',
      '<script src="https://example.org/app.js"></script><iframe src="account.html"></iframe>',
      '<img src="secrets.txt"><script src="db.json"></script><img src="source.js">',
    ].join(''))
    put('unused.svg', '<svg/>')
    put('account.html', 'account')
    put('db.json', '{}')
    put('source.js', '// script')
    put('secrets.txt', 'private')
    expect([...(await load()).assets.keys()]).toEqual(['index.html'])
  })

  it('fingerprints the immutable bytes of every dependency and checks live restrictions', async () => {
    put('index.html', '<script src="app.js"></script>')
    put('app.js', 'let text = "1"')
    const before = await load()
    expect(before.digest).toMatch(/^[a-f0-9]{64}$/)
    put('nested/unused.js', 'unused')
    expect(await before.current()).toBe(true)
    expect((await load()).digest).toBe(before.digest)
    put('app.js', 'let text = "2"')
    expect(before.assets.get('app.js')?.bytes.toString()).toBe('let text = "1"')
    expect(await before.current()).toBe(false)
    const next = await load()
    expect(next.digest).not.toBe(before.digest)
    let forbidden = false
    const read = (file: string) => !(forbidden && file === at('app.js'))
    const revocable = await load('index.html', read)
    forbidden = true
    expect(await revocable.current()).toBe(false)
    await expect(load('index.html', read)).rejects.toThrow(/restricted/i)
    fs.unlinkSync(at('app.js'))
    expect(await next.current()).toBe(false)
    await expect(load()).rejects.toThrow(WorkspaceReadError)
  })

  it('only lists regular HTML candidates, respects access, ranks common entries and limits discovery', async () => {
    for (const file of ['index.html', '防撞/页面.htm', 'public/index.html', 'dist/index.html', '.app/hidden.html',
      'private/data.html', 'node_modules/pkg/index.html', 'restricted/never.html', 'credentials.html',
      'demo/test/fixtures/depth/extra/deep.html', 'blocked.html', 'other.js']) put(file, '')
    const allowed = (file: string) => !['restricted', 'blocked.html'].includes(path.basename(file))
    expect(await listLiveEntries(cwd, allowed)).toEqual(['index.html', 'dist/index.html', 'public/index.html', '防撞/页面.htm'])
    for (let i = 0; i < 100; i++) put('sites/page-' + i + '.html', '')
    expect(await listLiveEntries(cwd, allowed)).toHaveLength(24)
    expect(await listLiveEntries(cwd, () => false)).toEqual([])
  })

  it('never follows directory aliases, file symlinks or hard links and notices file replacement', async () => {
    put('index.html', '<script src="app.js"></script>')
    put('sub/index.html', '')
    put('app.js', 'void 0')
    const project = await load()
    fs.linkSync(at('sub/index.html'), at('alternate.html'))
    fs.linkSync(at('app.js'), at('duplicate.js'))
    expect(await project.current()).toBe(false)
    await expect(load()).rejects.toThrow()
    await expect(load('alternate.html')).rejects.toThrow()
    if (process.platform !== 'win32') {
      fs.symlinkSync(at('sub'), at('alias'))
      fs.symlinkSync(at('index.html'), at('alias.html'))
      await expect(load('alias/index.html')).rejects.toThrow()
      await expect(load('alias.html')).rejects.toThrow()
    }
    expect(await listLiveEntries(cwd, allow)).toEqual(['index.html'])
  })

  it.each(['../index.html', 'C:/index.html', '/index.html', './index.html', '.env.html', 'dir//index.html', 'folder\\index.html',
    'index.html?go', 'index.html#frag', 'node_modules/p/index.html', 'credentials.html', 'auth.html', 'file:///index.html',
    'demo.jsp', 'local\0.html', 'bad\u202e.html'])('rejects non-canonical or private entry %s', async entry => {
    put('index.html', '')
    await expect(load(entry)).rejects.toThrow(WorkspaceReadError)
  })

  it.each(['../root.js', '%2E%2E/root.js', 'a%2Foutside.js', '../site/app.js', '..\\outside.js', 'private/account.js',
    '.credentials.js', '.git/app.js', 'node_modules/third.js', 'password.js', 'protected%5Cindex.js'])('blocks unsafe dependency %s', async ref => {
    put('site/index.html', '<script src="' + ref + '"></script>')
    put('site/app.js', 'void 0')
    put('root.js', 'void 0')
    const access = new Set<string>()
    await expect(load('site/index.html', file => { access.add(file); return true })).rejects.toThrow(WorkspaceReadError)
    expect(access.has(at('root.js'))).toBe(false)
  })

  it('rejects secrets, invalid UTF8, disguised text images and individual files above 1 MiB', async () => {
    put('index.html', '<script src="app.js"></script>')
    put('app.js', 'const DEPLOY_TOKEN="example-value-is-sensitive"')
    await expect(load()).rejects.toThrow(/Sensitive/)
    put('app.js', Buffer.from([0xff]))
    await expect(load()).rejects.toThrow(WorkspaceReadError)
    put('app.js', ' '.repeat(1024 * 1024 + 1))
    await expect(load()).rejects.toThrow(/1 MiB/)
    put('index.html', '<img src="logo.jpg">')
    put('logo.jpg', 'some text')
    await expect(load()).rejects.toThrow(/format/)
  })

  it('allows a minified script while bounding file count and total bytes', async () => {
    put('index.html', '<script src="app.js"></script>')
    put('app.js', '// ' + 'a'.repeat(20000))
    expect((await load()).assets.size).toBe(2)
    put('index.html', Array.from({ length: 96 }, (_, i) => '<script src="app' + i + '.js"></script>').join(''))
    await expect(load()).rejects.toThrow(/96 files/)
    put('index.html', Array.from({ length: 8 }, (_, i) => '<img src="img' + i + '.gif">').join(''))
    const bytes = Buffer.alloc(1024 * 1024)
    bytes.write('GIF89a')
    for (let i = 0; i < 8; i++) put('img' + i + '.gif', bytes)
    await expect(load()).rejects.toThrow(/8 MiB/)
  })
})
