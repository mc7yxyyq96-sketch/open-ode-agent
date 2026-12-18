import { afterEach, describe, expect, it } from 'vitest'
import type { LiveAsset, LiveBrowser, LiveProject } from '../src/live-types'
import { openLiveBrowser } from '../src/tools/live-browser'

const width = 860, height = 600
const native = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
const views = new Set<LiveBrowser>()
const asset = (body: string, mime = 'text/html'): LiveAsset => ({ bytes: Buffer.from(body), mime })
const entry = 'dist/选票 示例.html'
function project(html: string): LiveProject {
  return { entry, digest: '1'.repeat(64), assets: new Map([[entry, asset('<!doctype html>' + html)]]), current: async () => true }
}
async function open(site: LiveProject, signal?: AbortSignal) {
  const view = await openLiveBrowser(process.cwd(), site, { width, height }, signal)
  views.add(view)
  return view
}
const locate = (view: LiveBrowser, selector: string) => view.frame({ kind: 'locate', selector })
afterEach(async () => {
  await Promise.all([...views].map(view => view.close()))
  views.clear()
})

describe('Live preview browser', () => {
  it.each([{ width: 319, height }, { width: NaN, height }, { width: 1441, height }, { width, height: 359 },
    { width, height: 1200.5 }])('rejects invalid dimensions %o before spawning', async dimensions => {
    await expect(openLiveBrowser(process.cwd(), project(''), dimensions)).rejects.toThrow('viewport')
  })

  it('does not start a cancelled project or a non-HTML entry', async () => {
    const site = project('')
    await expect(open(site, AbortSignal.abort())).rejects.toThrow()
    site.assets.set(entry, asset('plain', 'text/plain'))
    await expect(open(site)).rejects.toThrow('entry')
  })

  native('loads a nested local module, styles and image, picks without clicking, then captures a genuine state change', async () => {
    const site = project(`<title>本地售票</title><link rel="stylesheet" href="/style.css?rev=1">
      <button id="choose"><i>单程</i></button><img src="./图.svg">
      <script src="scripts/app.js" type="module"></script>`)
    site.assets.set('dist/style.css', asset('button{position:absolute;top:12px;left:24px;width:180px;height:70px}', 'text/css'))
    site.assets.set('dist/scripts/app.js', asset(`import {fare} from './计算.js'
      const button = document.getElementById('choose')
      button.onclick = () => button.innerText = '双程 ¥' + (fare * 2)
      window.onload = () => { if (document.images[0].naturalWidth === 9) document.title += ' · 已加载' }`, 'text/javascript'))
    site.assets.set('dist/scripts/计算.js', asset('export const fare = 120', 'text/javascript'))
    site.assets.set('dist/图.svg', asset('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="7"></svg>', 'image/svg+xml'))
    const view = await open(site)
    const before = await view.frame({ kind: 'pick', x: 108, y: 45 })
    expect(before).toMatchObject({ title: '本地售票 · 已加载', width, height, errors: 0,
      target: { tag: 'button', selector: '#choose', label: '单程', x: 24, y: 12, width: 180, height: 70 } })
    const jpeg = Buffer.from(before.jpeg, 'base64')
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([255, 216]))
    const sof = jpeg.indexOf(Buffer.from([255, 192]))
    expect(sof).toBeGreaterThan(0)
    expect([jpeg.readUInt16BE(sof + 7), jpeg.readUInt16BE(sof + 5)]).toEqual([width, height])
    const clicked = await view.frame({ kind: 'click', x: 108, y: 45 })
    expect(clicked.target).toEqual(before.target)
    expect(clicked.jpeg).not.toBe(before.jpeg)
    expect((await locate(view, '#choose')).target?.label).toBe('双程 ¥240')
    expect((await view.frame()).target).toBeUndefined()
    const revised = await open(project('<button id="choose">修订稿</button>'))
    expect((await locate(revised, before.target!.selector)).target?.label).toBe('修订稿')
  })

  native('dispatches keyboard and wheel events, excludes form values and scrolls an offscreen locator into view', async () => {
    const view = await open(project(`<style>body{height:2500px;margin:0}input{width:220px;height:44px}#last{position:absolute;top:2020px}</style>
      <input id="search" placeholder="keyword"><button id="last">末尾</button>
      <script>document.querySelector("input").onkeydown = e => { if(e.key === 'Enter') document.title = '字符数 ' + e.target.value.length }
      addEventListener('scroll',()=>document.title='滑动')</script>`))
    await view.frame({ kind: 'click', x: 10, y: 10 })
    await view.frame({ kind: 'type', text: '设计测试' })
    await view.frame({ kind: 'key', key: 'Backspace' })
    await view.frame({ kind: 'key', key: 'Enter' })
    const result = await locate(view, '#search')
    expect(result.title).toBe('字符数 3')
    expect(result.target).toMatchObject({ tag: 'input', label: '' })
    await view.frame({ kind: 'scroll', x: 300, y: 280, deltaY: 500 })
    await expect.poll(async () => (await view.frame()).title, { timeout: 2000 }).toBe('滑动')
    const bottom = (await locate(view, '#last')).target!
    expect(bottom.y).toBeGreaterThan(0)
    expect(bottom.y + bottom.height).toBeLessThanOrEqual(height)
  })

  native('does not expose browser internals, access other origins or read resources outside the selected bundle', async () => {
    const site = project(`<div id="status">checking</div><script type="module">
      const outcomes = [self.origin, navigator.onLine, typeof window.process, typeof RTCPeerConnection, typeof Worker]
      for (const read of [() => parent.document.title, () => document.cookie, () => localStorage.length]) {
        try { read(); outcomes.push("unexpected") } catch { outcomes.push("denied") }
      }
      for (const url of ['/unknown.txt', 'https://blocked.invalid/nothing.txt', 'file:///never-read.txt']) {
        try { await fetch(url); outcomes.push("unexpected") } catch { outcomes.push("denied") }
      }
      document.querySelector('#status').textContent = outcomes.join('|')
    </script>`)
    site.assets.set('unknown.txt', asset('wrong root', 'text/plain'))
    const view = await open(site)
    const state = await locate(view, '#status')
    expect(state.target?.label).toBe('null|false|undefined|undefined|undefined|denied|denied|denied|denied|denied|denied')
    expect(state.errors).toBeGreaterThan(0)
  })

  native('resolves only unique visible controls in the isolated world and rejects invalid screen actions', async () => {
    const view = await open(project(`<div id="options"><button>X</button><button>Y</button></div>
      <button hidden>Z</button><p style="opacity:0">not visible</p>
      <script>document.querySelectorAll = () => []; document.elementFromPoint = () => document.body</script>`))
    for (const selector of ['button', 'button[hidden]', 'p', '[invalid', '#missing']) {
      expect((await locate(view, selector)).target).toBeUndefined()
    }
    const hit = (await locate(view, '#options button:nth-of-type(2)')).target!
    const actual = (await view.frame({ kind: 'pick', x: hit.x + 3, y: hit.y + 3 })).target!
    expect(actual.selector).toBe('#options > button:nth-of-type(2)')
    expect(actual.label).toBe('Y')
    await expect(view.frame({ kind: 'click', x: width, y: height })).rejects.toThrow('Invalid')
    await expect(view.frame({ kind: 'type', text: 'x'.repeat(2049) })).rejects.toThrow('Invalid')
    await expect(view.frame({ kind: 'scroll', x: 10, y: 10, deltaY: 4001 })).rejects.toThrow('Invalid')
  })

  native('gates replay on the current post-hover target and hides controls behind overlays', async () => {
    const view = await open(project(`<title>initial</title>
      <style>button {position:absolute;left:20px;top:40px;width:150px;height:80px;}</style>
      <button id="base">old</button>
      <button id="visible" onmouseenter="this.id='moved'" onclick="document.title='confirmed'">new</button>`))
    expect((await locate(view, '#base')).target).toBeUndefined()
    const click = { kind: 'click' as const, x: 50, y: 80 }
    const mismatch = await view.frame({ ...click, expectedSelector: '#visible' })
    expect(mismatch.target?.selector).toBe('#moved')
    expect(mismatch.title).toBe('initial')
    expect((await view.frame({ ...click, expectedSelector: '#moved' })).title).toBe('confirmed')
  })

  native('blocks navigation of the trusted holder even on a user click; never returns raw runtime errors', async () => {
    const view = await open(project(`<button id="try">open</button><script>
      document.getElementById('try').onclick = () => {
        try { top.location.href = 'https://blocked.invalid/' } catch { document.title = 'restricted' }
        throw Error('not for the desktop')
      }
    </script>`))
    const el = (await locate(view, '#try')).target!
    const result = await view.frame({ kind: 'click', x: el.x + 3, y: el.y + 3 })
    expect(result.title).toBe('restricted')
    expect(result.errors).toBeGreaterThan(0)
    expect(JSON.stringify(result)).not.toContain('not for the desktop')
    expect((await locate(view, '#try')).target?.label).toBe('open')
  })

  native('rejects simultaneous commands and cancels a pending capture when closed', async () => {
    const control = new AbortController()
    const view = await open(project('<h1>Hello</h1>'), control.signal)
    const capturing = expect(view.frame()).rejects.toThrow('stopped')
    const busy = expect(view.frame()).rejects.toThrow('busy')
    control.abort()
    await Promise.all([capturing, busy, view.close(), view.close()])
    await expect(view.frame()).rejects.toThrow('stopped')
  })
})
