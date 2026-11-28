// BL-256: Language servers page polish — the check-edits switch has its knob (and so does every `.switch` button),
// a failed start says why in plain words (no "pyright failed to start: pyright exited (1):" prefix, no "Node.js v24"
// footer) with its stderr folded under "Show output", Known servers says "Couldn't start" instead of "Ready" for it,
// and the full start command (with arguments) is shown.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { LspStatusResponse } from '@ode/server'
import { commandLine, failureText, logToggleText, serverStateText } from '../src/renderer/src/lib/language-servers'
import { LanguageServersPage } from '../src/renderer/src/ui/LanguageServers'
import { setLangPref } from '../src/renderer/src/i18n'

const desktop = resolve(import.meta.dirname, '..')
afterEach(() => setLangPref('en'))

const LOG = [
  'node:internal/modules/cjs/loader:1228',
  '  throw err;',
  '  ^',
  '',
  "Error: Cannot find module '/home/u/missing-pyright.mjs'",
  '    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)',
  '}',
  '',
  'Node.js v24.22.1',
].join('\n')

const status: LspStatusResponse = {
  cwd: '/home/u/proj',
  servers: [
    {
      id: 'python',
      name: 'pyright',
      extensions: ['.py'],
      state: 'found',
      command: '/usr/bin/node',
      args: ['/home/u/missing-pyright.mjs', '--stdio'],
      from: 'override',
      install: 'npm i -g pyright',
    },
    {
      id: 'typescript',
      name: 'typescript-language-server',
      extensions: ['.ts'],
      state: 'found',
      command: '/home/u/proj/node_modules/.bin/typescript-language-server',
      args: ['--stdio'],
      from: 'project',
      install: 'npm i -g typescript-language-server typescript',
    },
  ],
  running: [],
  starting: [],
  failed: [
    {
      id: 'python',
      name: 'pyright',
      root: '/home/u/proj',
      error: "pyright failed to start: pyright exited (1): Error: Cannot find module '/home/u/missing-pyright.mjs'",
      at: new Date(Date.now() - 5000).toISOString(),
      log: LOG,
    },
  ],
  idleMs: 600_000,
  allOff: false,
  autoDiagnostics: { on: false, source: 'default' },
}
const props = (s: LspStatusResponse) => ({ client: {} as any, cwd: '/home/u/proj', home: '/home/u', onClose() {}, initial: s })

describe('BL-256 words', () => {
  it('failureText drops the repeated prefix, names the exit and shortens home paths', () => {
    expect(failureText(status.failed[0]!, '/home/u')).toEqual({ reason: "Error: Cannot find module '~/missing-pyright.mjs'", exit: 'exit code 1' })
    expect(failureText({ name: 'gopls', error: 'gopls failed to start: gopls exited (SIGKILL)' })).toEqual({
      reason: 'It stopped right away without saying why.',
      exit: 'signal SIGKILL',
    })
    expect(failureText({ name: 'gopls', error: 'gopls failed to start: spawn /x/gopls EACCES' })).toEqual({ reason: 'spawn /x/gopls EACCES' })
    // names with regex characters are matched literally
    expect(failureText({ name: 'c++ls (beta)', error: 'c++ls (beta) failed to start: c++ls (beta) exited (2): boom' }).reason).toBe('boom')
    setLangPref('zh-CN')
    expect(failureText(status.failed[0]!).exit).toBe('退出码 1')
  })

  it('commandLine shows arguments, quotes spaces and shortens home', () => {
    expect(commandLine(status.servers[0]!, '/home/u')).toBe('/usr/bin/node ~/missing-pyright.mjs --stdio')
    expect(commandLine({ command: '/opt/my tools/pyright', args: ['--stdio'] })).toBe('"/opt/my tools/pyright" --stdio')
    expect(commandLine({ command: '/usr/bin/clangd' })).toBe('/usr/bin/clangd')
  })

  it('logToggleText and the Known servers chip after a failed start', () => {
    expect(logToggleText(false, LOG)).toBe('Show output (9 lines)')
    expect(logToggleText(false, 'one')).toBe('Show output (1 line)')
    expect(logToggleText(true, LOG)).toBe('Hide output')
    expect(serverStateText(status.servers[0]!, true)).toMatchObject({ tone: 'bad', label: 'Couldn’t start' })
    expect(serverStateText(status.servers[0]!)).toMatchObject({ tone: 'ok', label: 'Ready' })
    setLangPref('zh-CN')
    expect(logToggleText(false, LOG)).toBe('查看输出（9 行）')
    expect(logToggleText(true, LOG)).toBe('隐藏输出')
  })
})

describe('BL-256 page', () => {
  it('the check-edits switch has a knob', () => {
    const h = renderToStaticMarkup(createElement(LanguageServersPage, props(status)))
    expect(h).toMatch(/data-testid="ls-auto-switch"[^>]*><span class="knob"><\/span><\/button>/)
  })

  it('failed row: plain reason, exit code, folded output; Known servers says Couldn’t start; full command', () => {
    const h = renderToStaticMarkup(createElement(LanguageServersPage, props(status)))
    expect(h).toContain('data-testid="ls-failed-reason"')
    expect(h).toContain('Error: Cannot find module &#x27;~/missing-pyright.mjs&#x27;')
    expect(h).not.toMatch(/ls-err[^>]*>pyright failed to start/)
    expect(h).toContain('exit code 1')
    expect(h).toContain('Show output (9 lines)')
    expect(h).not.toContain('data-testid="ls-log"')
    expect(h).toMatch(/data-id="python" data-state="found">[\s\S]*?ls-chip tone-bad">Couldn’t start</)
    expect(h).toContain('/usr/bin/node ~/missing-pyright.mjs --stdio')
    expect(h).toContain('~/proj/node_modules/.bin/typescript-language-server --stdio')
  })

  it('Show output unfolds the stderr with a copy button, and folds it again', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    await act(async () => root.render(createElement(LanguageServersPage, props(status))))
    const toggle = el.querySelector('[data-testid=ls-log-toggle]') as HTMLButtonElement
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toContain('Hide output')
    const pre = el.querySelector('[data-testid=ls-log] pre')!
    expect(pre.textContent).toContain('Node.js v24.22.1')
    expect(pre.textContent).toContain("Cannot find module '~/missing-pyright.mjs'")
    expect(el.querySelector('.ls-log-copy')?.getAttribute('aria-label')).toBe('Copy output')
    await act(async () => toggle.click())
    expect(el.querySelector('[data-testid=ls-log]')).toBeNull()
    await act(async () => root.unmount())
    el.remove()
  })

  it('a failure with no output has no toggle; a folder elsewhere is named', () => {
    const h = renderToStaticMarkup(
      createElement(
        LanguageServersPage,
        props({ ...status, failed: [{ ...status.failed[0]!, root: '/home/u/other', log: undefined }] }),
      ),
    )
    expect(h).not.toContain('ls-log-toggle')
    expect(h).toContain('~/other')
    // the failure is for another folder, so this folder's pyright is still Ready with a Start button
    expect(h).toMatch(/data-id="python" data-state="found">[\s\S]*?ls-chip tone-ok">Ready</)
  })
})

describe('every .switch button has a knob (BL-256 guard)', () => {
  it('no knob-less switch in the renderer', () => {
    const dir = resolve(desktop, 'src/renderer/src/ui')
    const bad: string[] = []
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.tsx'))) {
      const src = readFileSync(resolve(dir, f), 'utf8')
      const re = /<button\b[^>]*?className=\{?[`'"]switch\b/g
      let m: RegExpExecArray | null
      while ((m = re.exec(src))) {
        // the knob must come before this button closes
        const rest = src.slice(m.index)
        const close = rest.search(/<\/button>|\/>\s*\n/)
        if (!rest.slice(0, close).includes('className="knob"')) bad.push(`${f}:${src.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(bad).toEqual([])
  })
})
