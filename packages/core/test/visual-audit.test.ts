import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LiveProject, VisualSpec } from '../src/live-types'
import { loadLiveProject } from '../src/tools/live-project'
import { auditVisual, failureVisual, validVisualSpec } from '../src/tools/visual-audit'

const entry = 'index.html'
const native = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
const site = (html: string): LiveProject => ({
  entry, digest: 'a'.repeat(64), current: async () => true,
  assets: new Map([[entry, { bytes: Buffer.from('<!doctype html><meta charset="utf-8">' + html), mime: 'text/html' }]]),
})
const check = (html: string, spec: Omit<VisualSpec, 'entry'> = {}) => auditVisual(process.cwd(), site(html), { entry, ...spec })

describe('visual acceptance contract', () => {
  it('accepts a layout request or a bounded click journey and literal expected text', () => {
    expect(validVisualSpec({ entry })).toBe(true)
    expect(validVisualSpec({ entry: '手机 主页/index.htm', clicks: ['#产品 > button.sale:nth-of-type(2)', '[data-testid="pay"]'],
      expect: { selector: '.popup #fare', text: '¥432' } })).toBe(true)
    expect(validVisualSpec({ entry, clicks: Array(10).fill('#add') })).toBe(true)
  })

  it.each([
    null, false, [], { entry: 'https://remote.invalid/x.html' }, { entry: '/index.html' }, { entry: 'a/../index.html' },
    { entry: 'proj%2fdata.html' }, { entry: 'index.js' }, { entry: '.private/index.htm' }, { entry: 'x\\y.htm' },
    { entry, viewport: { width: 999 } }, { entry, passed: true }, { entry, expect: null },
    { entry, clicks: Array(11).fill('#ok') }, { entry, clicks: 'submit()' }, { entry, clicks: [null] },
    { entry, clicks: [{}] }, { entry, clicks: ['#go,#missing'] }, { entry, clicks: ['#ok + div'] },
    { entry, clicks: ['input[value^="abc"]'] }, { entry, clicks: ['button:has(input)'] }, { entry, clicks: ['*'] },
    { entry, clicks: ['#ok > > #cancel'] }, { entry, clicks: ['#' + 'a'.repeat(513)] },
    { entry, expect: { selector: '#paid', text: 'ok', eval: 'eval' } },
    { entry, expect: { selector: '#paid', text: 'ok\u202e' } },
    { entry, expect: { selector: '#paid', text: ' ' } }, { entry, expect: { selector: '#paid', text: 'a'.repeat(129) } },
  ])('rejects unsafe, malformed or unbounded input %o', value => expect(validVisualSpec(value)).toBe(false))

  it('cannot pass an unavailable report, a mismatched entry, a cancelled or stale snapshot', async () => {
    const failed = failureVisual({ entry })
    expect(failed).toMatchObject({ entry, digest: '', passed: false })
    expect(failed.screens.map(s => s.issues[0].code)).toEqual(['unavailable', 'unavailable'])
    const old = { ...site(''), current: vi.fn(async () => false) }
    await expect(auditVisual(process.cwd(), old, { entry: 'other.html' })).rejects.toThrow('Invalid')
    await expect(auditVisual(process.cwd(), old, { entry }, AbortSignal.abort())).rejects.toThrow()
    expect(old.current).not.toHaveBeenCalled()
    await expect(auditVisual(process.cwd(), old, { entry })).rejects.toThrow('changed')
  })
})

describe('real offline visual inspection', () => {
  native('loads the ticket project, dispatches two real clicks and verifies a modal on both screens', async () => {
    const cwd = path.resolve(import.meta.dirname, '../../../examples/fold-live')
    const project = await loadLiveProject(cwd, entry, () => true)
    const report = await auditVisual(cwd, project, { entry, clicks: ['#plus', '#book'], expect: { selector: '#paid', text: '¥240' } })
    expect(report).toMatchObject({ passed: true, digest: project.digest, screens: [
      { width: 1024, height: 720, steps: 2, issues: [] }, { width: 390, height: 780, steps: 2, issues: [] },
    ] })
    for (const row of report.screens) {
      expect(row.hash).toMatch(/^[a-f0-9]{64}$/)
      expect(row.pixels).toBeGreaterThan(1_000)
    }
    expect(report.screens[0].hash).not.toBe(report.screens[1].hash)
    expect(JSON.stringify(report)).not.toMatch(/jpeg|¥240|晴岚线/)
  })

  native('distinguishes a uniform compositor image from real canvas pixels without DOM text', async () => {
    const result = await check('<canvas></canvas><script>if(innerWidth>700)document.querySelector("canvas").getContext("2d").fillRect(12,22,40,35)</script>')
    expect(result).toMatchObject({ passed: false, screens: [
      { issues: [] }, { pixels: 0, issues: [{ code: 'blank' }] },
    ] })
    expect(result.screens[0].pixels).toBeGreaterThan(1200)
  })

  native('catches phone-only overflow, fully blocked buttons and clipped labels in the isolated world', async () => {
    const result = await check('<style>@media(max-width:600px){main{width:550px} #buy,aside{position:absolute;left:20px;top:80px;width:100px;height:50px} aside{background:white} #next{white-space:nowrap;overflow:hidden;width:42px}}</style>' +
      '<main><button id="buy">Buy</button><aside></aside><button id="next">Read the complete statement</button></main>' +
      '<script>document.querySelectorAll=()=>[];document.elementsFromPoint=()=>[]</script>')
    expect(result.passed).toBe(false)
    expect(result.screens[0].issues).toEqual([])
    expect(result.screens[1].issues).toMatchObject([{ code: 'overflow' },
      { code: 'covered', selector: '#buy' }, { code: 'clipped', selector: '#next' }])
  })

  native('records a broken graphic and runtime errors with no project text or form data', async () => {
    const result = await check('<img id="logo" src="data:image/png;base64,AAAA"><input value="private-field">' +
      '<script>console.error("private-console");throw Error("private-exception")</script>')
    expect(result.passed).toBe(false)
    expect(result.screens[0].issues).toMatchObject([{ code: 'broken-image', selector: '#logo' }, { code: 'runtime' }])
    expect(JSON.stringify(result)).not.toContain('private')
  })

  native('scrolls to a target and polls a delayed result without clicking twice', async () => {
    const result = await check('<div style="height:1400px">Page</div><button data-testid="add">Add</button><span id="sum">0</span>' +
      '<script>let count=0;document.querySelector("button").onclick=()=>setTimeout(()=>document.querySelector("span").textContent=++count,130)</script>',
    { clicks: ['[data-testid="add"]'], expect: { selector: '#sum', text: '1' } })
    expect(result).toMatchObject({ passed: true, screens: [{ steps: 1 }, { steps: 1 }] })
  })

  native('never credits aria-label as visible text or reads an input value', async () => {
    const result = await check('<span aria-label="private-label" id="out">private-text</span><input value="private-label"><script>if(innerWidth<500)document.querySelector("span").removeAttribute("id"),document.querySelector("input").id="out"</script>',
      { expect: { selector: '#out', text: 'private-label' } })
    expect(result).toMatchObject({ passed: false, screens: [{ issues: [{ code: 'mismatch' }] }, { issues: [{ code: 'missing' }] }] })
    expect(JSON.stringify(result)).not.toMatch(/private-text|private-label/)
  })

  native('does not approve an old value still visible immediately after a click', async () => {
    const result = await check('<button onclick="setTimeout(()=>document.querySelector(\'span\').textContent=99,45)">Buy</button><span>10</span>',
      { clicks: ['button'], expect: { selector: 'span', text: '10' } })
    expect(result).toMatchObject({ passed: false, screens: [
      { steps: 1, issues: [{ code: 'mismatch' }] }, { steps: 1, issues: [{ code: 'mismatch' }] },
    ] })
  })

  native('rejects an invisible matched value on a nonblank page by measuring the actual text pixels', async () => {
    const result = await check('<h1>Ticket</h1><p style="color:white;background:white;padding:32px">12345</p>',
      { expect: { selector: 'p', text: '12345' } })
    for (const row of result.screens) {
      expect(row.pixels).toBeGreaterThan(0)
      expect(row.issues).toMatchObject([{ code: 'missing', selector: 'p', detail: expect.stringContaining('contrast') }])
    }
  })

  native('stops on disabled controls or a hover substitution before allowing another click', async () => {
    const result = await check('<button id="go" onmouseenter="this.replaceWith(this.cloneNode())" onclick="throw Error()">Go</button>' +
      '<script>if(innerWidth<500)document.querySelector("button").disabled = true</script>', { clicks: ['#go', '#next'] })
    expect(result).toMatchObject({ passed: false, screens: [
      { steps: 0, issues: [{ code: 'covered' }] }, { steps: 0, issues: [{ code: 'disabled' }] },
    ] })
  })

  native('discards measurements when files change during the run', async () => {
    const current = vi.fn(async () => false).mockResolvedValueOnce(true)
    await expect(auditVisual(process.cwd(), { ...site('<h1>Old</h1>'), current }, { entry })).rejects.toThrow('changed')
    expect(current).toHaveBeenCalledTimes(2)
  })
})
