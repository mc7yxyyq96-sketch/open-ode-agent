import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { killCommandTree } from '../sandbox/shell'
import { WorkspaceReadError } from './work-read'

// The host may pin a browser outside the workspace. Never resolve the program
// through shell state, the project, PATH, arguments from a worker or a page.
export async function chromiumExecutable(cwd: string) {
  const pinned = process.env.OPENODE_CHROMIUM_PATH
  const candidates = pinned !== undefined ? [pinned] : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
    : process.platform === 'win32'
      ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
      : ['/usr/lib/chromium/chromium', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  const root = await realpath(cwd)
  for (const file of candidates) {
    if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file)) continue
    try {
      const resolved = await realpath(file)
      const rel = path.relative(root, resolved)
      if (!rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) continue
      if (!(await stat(resolved)).isFile()) continue
      await access(resolved, constants.X_OK)
      return resolved
    } catch { /* next installation */ }
  }
  throw new WorkspaceReadError('Install Chrome or Chromium in a standard location, or set OPENODE_CHROMIUM_PATH outside the workspace.')
}

// Chrome DevTools pipe framing. One outstanding command at a time. No debugging
// socket or browser endpoint is exposed to any other session or application.
async function* messages(pipe: Readable) {
  pipe.setEncoding('utf8')
  let data = ''
  for await (const chunk of pipe) {
    data += chunk
    if (data.length > 2_000_000) throw new Error('Oversized browser response')
    for (let end = data.indexOf('\0'); end >= 0; end = data.indexOf('\0')) {
      const frame = data.slice(0, end)
      data = data.slice(end + 1)
      if (frame) yield JSON.parse(frame)
    }
  }
}

// The title and table number travel as CDP values. Never interpolate page
// data, user input, selectors or code into this fixed browser function.
const inspect = String.raw`function (expand, title, table) {
  const label = text => text.trim().replace(/\s+/gu, ' ')
  const details = [...document.querySelectorAll('details')]
  const summary = node => node.querySelector(':scope > summary')
  // Chromium can report layout rectangles in a closed details element,
  // even for a table whose cells have no visible text. Only the summary
  // belongs to the rendered part of each collapsed ancestor.
  const visible = node => {
    for (let d = node.parentElement; d; d = d.parentElement) {
      if (d.tagName === 'DETAILS' && !d.open && !summary(d)?.contains(node)) return false
    }
    return node.getClientRects().length > 0
  }
  const matches = title ? details.filter(d => {
    const s = summary(d)
    return s && visible(s) && label(s.innerText) === label(title)
  }) : []
  if (title && matches.length !== 1) return { error: 'title' }
  let opened = 0
  for (const d of expand ? details : matches) {
    if (d.open) continue
    const s = summary(d)
    if (s) s.click()
    else d.open = true
    if (d.open) opened++
    else return { error: 'click' }
  }
  const links = [...document.querySelectorAll('span[data-ode-anchor]')].filter(visible)
    .map(a => ({id: Number(a.dataset.odeAnchor), label: a.innerText.trim().slice(0, 160)}))
  const candidates = [...document.querySelectorAll('table')].filter(visible)
  const tables = candidates.slice(0, 10).map((t, i) => {
    const rows = [...t.rows].filter(visible)
    const columns = rows[0] ? [...rows[0].cells].map(c => c.innerText.trim()) : []
    const complex = !!(t.querySelector('table, tfoot, details, [data-ode-merged]') ||
      t.parentElement.closest('table') || (t.tHead && t.tHead.rows.length > 1))
    return {table: i + 1, caption: label(t.caption?.innerText || '').slice(0, 120),
      columns, rows: Math.max(0, rows.length - 1), complex}
  })
  const selected = candidates[table - 1]
  const cells = selected && !tables[table - 1]?.complex ? [...selected.rows].filter(visible)
    .map(r => [...r.cells].map(c => c.innerText.trim())) : undefined
  return {opened, text:document.body.innerText, links, tables, cells, moreTables:candidates.length > 10}
}`

export type VisibleTable = { table: number; caption: string; columns: string[]; rows: number; complex: boolean }
type Selection = { expand?: boolean; expandTitle?: string; table?: number }

export async function inspectSnapshot(cwd: string, html: string, selection: Selection, signal?: AbortSignal) {
  const program = await chromiumExecutable(cwd)
  signal?.throwIfAborted()
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ode-chrome-'))
  try {
    const child = spawn(program, [
      '--headless', '--remote-debugging-pipe', '--no-startup-window', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-default-apps', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND', '--user-data-dir=' + path.join(dir, 'profile'),
    ], {
      shell: false, detached: process.platform !== 'win32', windowsHide: true, cwd: dir, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: process.platform === 'win32'
        ? { SystemRoot: 'C:\\Windows', USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir, TEMP: dir, TMP: dir }
        : { HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, LANG: 'C.UTF-8', PATH: '/usr/bin:/bin' },
    })
    const [,,, input, output] = child.stdio
    if (!(input instanceof Writable) || !(output instanceof Readable)) {
      child.once('error', () => { /* launch failed without creating the browser pipes */ })
      killCommandTree(child)
      throw new WorkspaceReadError('Cannot start a private Chromium session.')
    }
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve())
      child.once('error', () => { output.destroy(); resolve() })
    })
    const deadline = AbortSignal.timeout(10_000)
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline
    const stop = () => { input.destroy(); output.destroy(); killCommandTree(child) }
    input.on('error', () => output.destroy())
    output.on('error', () => { /* the protocol iterator reports a failed read */ })
    abort.addEventListener('abort', stop, { once: true })
    let id = 0
    const frames = messages(output)
    const command = async (method: string, params: object, sessionId?: string) => {
      abort.throwIfAborted()
      input.write(JSON.stringify({ method, params, sessionId, id: ++id }) + '\0')
      for (;;) {
        const { value, done } = await frames.next()
        if (done) throw new Error('Browser stopped')
        if (value.id !== id) continue
        if (value.error) throw new Error('Browser rejected the action')
        return value.result
      }
    }
    try {
      const { targetId } = await command('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true })
      await command('Network.enable', {}, sessionId)
      await command('Network.setBlockedURLs', { urls: ['*'] }, sessionId)
      const { frameTree } = await command('Page.getFrameTree', {}, sessionId)
      await command('Page.setDocumentContent', { frameId: frameTree.frame.id, html }, sessionId)
      const { result: doc } = await command('Runtime.evaluate', { expression: 'document' }, sessionId)
      const { result } = await command('Runtime.callFunctionOn', {
        objectId: doc.objectId, functionDeclaration: inspect, returnByValue: true,
        arguments: [!!selection.expand, selection.expandTitle ?? '', selection.table ?? 0].map(value => ({ value })),
      }, sessionId)
      const value = result?.value
      if (value?.error === 'title') throw new WorkspaceReadError('Use one exact, unique visible details title.')
      if (value?.error === 'click') throw new WorkspaceReadError('The requested details did not open.')
      if (typeof value?.text !== 'string' || !Number.isSafeInteger(value.opened)) throw new Error('Incomplete browser response')
      if (!Array.isArray(value.links) || value.links.length > 512 ||
          value.links.some((a: {id: number; label: string}) => !Number.isSafeInteger(a?.id) || typeof a.label !== 'string'))
        throw new Error('Invalid browser links')
      const strings = (v: unknown) => Array.isArray(v) && v.every(cell => typeof cell === 'string')
      if (!Array.isArray(value.tables) || value.tables.length > 10 || value.tables.some((t: VisibleTable, index: number) =>
        t?.table !== index + 1 || typeof t.caption !== 'string' || !strings(t.columns) || typeof t.complex !== 'boolean' ||
        !Number.isSafeInteger(t.rows) || t.rows < 0) ||
        (value.cells !== undefined && (!Array.isArray(value.cells) || !value.cells.every(strings)))) throw new Error('Invalid table response')
      return {
        text: value.text as string, opened: value.opened as number, links: value.links as { id: number; label: string }[],
        tables: value.tables as VisibleTable[], cells: value.cells as string[][] | undefined, moreTables: !!value.moreTables,
      }
    } catch (e) {
      if (e instanceof WorkspaceReadError) throw e
      throw new WorkspaceReadError(deadline.aborted ? 'Chromium timed out.' : 'Cannot inspect this snapshot. Check the Chromium installation and sandbox support.')
    } finally {
      abort.removeEventListener('abort', stop)
      if (!input.destroyed) input.end(JSON.stringify({ id: ++id, method: 'Browser.close' }) + '\0')
      await Promise.race([exited, delay(800, undefined, { ref: false })])
      if (child.exitCode === null && child.signalCode === null) stop()
      await exited
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })
  }
}
