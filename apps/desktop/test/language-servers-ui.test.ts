// BL-072c: Settings → Language servers. Known servers (ready / not installed / off, where each was found), what runs
// with its open files and problems, Start / Restart / Stop, recent failures and the "check every edit" switch with
// where its value comes from. Copy is checked in English and Chinese.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { LspStatusResponse } from '@ode/server'
import {
  actionNote,
  autoDiagText,
  autoNote,
  levelText,
  idleText,
  openFilesText,
  problemsText,
  runningTimes,
  runningTitle,
  serversSummary,
  serverStateText,
  sortServers,
  switchOn,
} from '../src/renderer/src/lib/language-servers'
import { LanguageServersPage } from '../src/renderer/src/ui/LanguageServers'
import { setLangPref } from '../src/renderer/src/i18n'

const desktop = resolve(import.meta.dirname, '..')
afterEach(() => setLangPref('en'))
const NOW = Date.parse('2026-11-01T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

const servers: LspStatusResponse['servers'] = [
  {
    id: 'typescript',
    name: 'typescript-language-server',
    extensions: ['.ts', '.tsx'],
    state: 'found',
    command: '/home/u/proj/node_modules/.bin/typescript-language-server',
    from: 'project',
    install: 'npm i -g typescript-language-server typescript',
    fallback: 'npx tsc --noEmit',
  },
  {
    id: 'rust',
    name: 'rust-analyzer',
    extensions: ['.rs'],
    state: 'missing',
    install: 'rustup component add rust-analyzer',
  },
  {
    id: 'python',
    name: 'pyright',
    extensions: ['.py'],
    state: 'missing',
    install: 'npm i -g pyright',
    fallback: 'python -m pyflakes',
  },
  {
    id: 'go',
    name: 'gopls',
    extensions: ['.go'],
    state: 'off',
    install: 'go install golang.org/x/tools/gopls@latest',
  },
]
const base: LspStatusResponse = {
  cwd: '/home/u/proj',
  servers,
  running: [],
  starting: [],
  failed: [],
  idleMs: 600_000,
  allOff: false,
  autoDiagnostics: { on: false, source: 'default' },
}
const running: LspStatusResponse = {
  ...base,
  running: [
    {
      id: 'typescript',
      name: 'typescript-language-server',
      root: '/home/u/proj',
      pid: 4242,
      startedAt: ago(300_000),
      lastUsed: ago(10_000),
      openFiles: 3,
      errors: 2,
      warnings: 1,
    },
    {
      id: 'typescript',
      name: 'typescript-language-server',
      root: '/home/u/other',
      pid: 4343,
      startedAt: ago(3_600_000),
      lastUsed: ago(120_000),
      openFiles: 1,
      errors: 0,
      warnings: 0,
    },
  ],
  failed: [
    {
      id: 'python',
      name: 'pyright',
      root: '/home/u/proj',
      error: 'pyright failed to start: exited with code 1',
      at: ago(20_000),
    },
  ],
  autoDiagnostics: { on: true, source: 'user', user: true },
}
const html = (s: LspStatusResponse) =>
  renderToStaticMarkup(
    createElement(LanguageServersPage, {
      client: {} as any,
      cwd: '/home/u/proj',
      home: '/home/u',
      onClose() {},
      initial: s,
    }),
  )

describe('language server words', () => {
  it('auto-diagnostics source lines and switch position', () => {
    expect(autoDiagText({ on: false, source: 'default' }).source).toBe('Off by default.')
    expect(autoDiagText({ on: true, source: 'user', user: true }).source).toBe('Saved in ~/.ode/settings.json.')
    const env = autoDiagText({ on: true, source: 'env' })
    expect(env.locked).toBe(true)
    expect(env.source).toMatch(/ODE_AUTO_DIAGNOSTICS/)
    const proj = autoDiagText(
      {
        on: false,
        source: 'project',
        user: true,
        file: '/home/u/proj/.ode/settings.json',
      },
      '/home/u',
    )
    expect(proj.locked).toBe(false)
    expect(proj.source).toBe(
      'Off for this folder because ~/proj/.ode/settings.json says so. The switch sets your default for other folders.',
    )
    // the switch shows (and writes) the user's default, not the folder override
    expect(switchOn({ on: false, source: 'project', user: true })).toBe(true)
    expect(switchOn({ on: true, source: 'env' })).toBe(true)
  })

  it('running rows', () => {
    expect(runningTitle(base)).toBe('Nothing running')
    expect(runningTitle(running)).toBe('2 servers running')
    expect(idleText(600_000)).toMatch(/after 10 minutes without use/)
    expect(idleText(60_000)).toMatch(/after 1 minute without/)
    expect(runningTimes(running.running[0]!, NOW)).toBe('started 5m ago · used just now')
    expect(openFilesText(1)).toBe('1 open file')
    expect(openFilesText(0)).toBe('No open files')
    expect(problemsText({ errors: 2, warnings: 1 })).toEqual({
      tone: 'bad',
      text: '2 errors · 1 warning',
    })
    expect(problemsText({ errors: 0, warnings: 3 })).toEqual({
      tone: 'warn',
      text: '3 warnings',
    })
    expect(problemsText({ errors: 0, warnings: 0 })).toEqual({
      tone: 'ok',
      text: 'No problems',
    })
  })

  it('server states, order and notes', () => {
    expect(serverStateText(servers[0]!)).toEqual({
      tone: 'ok',
      label: 'Ready',
      detail: 'from this folder’s node_modules',
    })
    expect(serverStateText(servers[1]!).detail).toBe('Without it the agent can’t check .rs files.')
    expect(serverStateText(servers[2]!).detail).toBe('Without it the agent runs python -m pyflakes to find errors.')
    expect(serverStateText(servers[3]!).detail).toBe('Turned off with ODE_LSP or ODE_LSP_GO=off.')
    expect(serverStateText({ ...servers[0]!, from: 'override' }).detail).toBe('set by ODE_LSP_TYPESCRIPT')
    expect(sortServers(servers).map((s) => s.id)).toEqual(['typescript', 'python', 'rust', 'go'])
    expect(serversSummary(servers)).toBe('1 of 4 ready for this folder')
    expect(actionNote('start', 'tsls', { ok: true, status: base })).toBe('tsls started.')
    expect(actionNote('stopAll', '', { ok: true, stopped: 2, status: base })).toBe('Stopped 2 servers.')
    expect(actionNote('stopAll', '', { ok: true, stopped: 0, status: base })).toBe('Nothing was running.')
    expect(actionNote('start', 'tsls', { ok: false, error: 'boom', status: base })).toBe('boom')
    expect(autoNote(true)).toBe('Edits are checked from the next one on.')
  })

  it('reads in Chinese', () => {
    setLangPref('zh-CN')
    expect(runningTitle(running)).toBe('2 个服务器正在运行')
    expect(problemsText({ errors: 2, warnings: 1 }).text).toBe('2 个错误 · 1 个警告')
    expect(serversSummary(servers)).toBe('此文件夹可用 1/4 个')
    expect(autoDiagText({ on: false, source: 'default' }).title).toBe('每次编辑都让语言服务器检查')
    expect(openFilesText(3)).toBe('打开了 3 个文件')
    expect(serverStateText(servers[1]!).label).toBe('未安装')
  })
})

describe('Language servers page', () => {
  it('nothing running: idle note, Start for ready servers, install commands for missing ones', () => {
    const h = html(base)
    expect(h).toContain('data-testid="language-servers"')
    expect(h).toContain('data-testid="ls-none-running"')
    expect(h).toContain('stops by itself after 10 minutes')
    expect((h.match(/data-testid="ls-start"/g) ?? []).length).toBe(1)
    expect(h).toContain('rustup component add rust-analyzer')
    expect(h).toContain('data-state="off"')
    expect(h).toContain('aria-checked="false"')
    expect(h).not.toContain('ls-stop-all')
  })

  it('running servers: this folder first with problems and pid, Restart/Stop, failures, Stop all', () => {
    const h = html(running)
    expect((h.match(/data-testid="ls-running"/g) ?? []).length).toBe(2)
    expect(h).toContain('this folder')
    expect(h).toContain('~/other')
    expect(h).toContain('2 errors · 1 warning')
    expect(h).toContain('pid 4242')
    expect(h).toContain('data-testid="ls-restart"')
    expect(h).toContain('data-testid="ls-stop-all"')
    expect(h).toContain('data-testid="ls-failed"')
    expect(h).toContain('exited with code 1')
    // the typescript server already runs here, so no Start button for it
    expect(h).not.toContain('data-testid="ls-start"')
    expect(h).toContain('aria-checked="true"')
  })

  it('env-locked switch and ODE_LSP=off banner', () => {
    const h = html({
      ...base,
      allOff: true,
      autoDiagnostics: { on: true, source: 'env' },
    })
    expect(h).toContain('data-testid="ls-all-off"')
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*data-testid="ls-auto-switch"/)
    expect(h).toContain('data-source="env"')
  })

  it('renders in Chinese', () => {
    setLangPref('zh-CN')
    const h = html(running)
    expect(h).toContain('语言服务器')
    expect(h).toContain('已知服务器')
    expect(h).toContain('无法启动')
  })

  it('is reachable from the command palette, lazily loaded, with zh copy for its labels', () => {
    // BL-342: palette id lives in ui/app-commands.tsx; page mount stays in App.tsx
    const app =
      readFileSync(resolve(desktop, 'src/renderer/src/App.tsx'), 'utf8') +
      readFileSync(resolve(desktop, 'src/renderer/src/ui/app-commands.tsx'), 'utf8')
    expect(app).toContain("{ id: 'languageServers'")
    expect(app).toContain('<LanguageServersPage')
    expect(readFileSync(resolve(desktop, 'src/renderer/src/ui/LazyPages.tsx'), 'utf8')).toContain("import('./LanguageServers')")
    const zh = readFileSync(resolve(desktop, 'src/renderer/src/i18n/zh-CN.ts'), 'utf8')
    expect(zh).toContain('"Language servers": "语言服务器"')
    expect(zh).toContain('"LSP: installed, running, restart, check edits"')
  })
})

describe('Report level (BL-072e)', () => {
  it('words, where the value comes from, and the segmented choice', () => {
    const d = levelText({ on: true, source: 'user', user: true, level: 'errors', levelSource: 'default' })
    expect(d).toMatchObject({ label: 'Report', value: 'errors', locked: false })
    expect(d.source).toBeUndefined()
    expect(d.options.map((o) => o.label)).toEqual(['Errors', 'Errors and warnings'])
    expect(levelText({ on: true, source: 'user', level: 'warnings', levelSource: 'env' })).toMatchObject({
      value: 'warnings',
      locked: true,
      source: 'Set by ODE_AUTO_DIAGNOSTICS_LEVEL in the environment.',
    })
    const proj = levelText(
      { on: true, source: 'user', level: 'warnings', levelSource: 'project', userLevel: 'errors', levelFile: '/home/u/proj/.ode/settings.json' },
      '/home/u',
    )
    // the choice shows (and writes) the user's default, not the folder override
    expect(proj.value).toBe('errors')
    expect(proj.source).toBe('This folder reports warnings too because ~/proj/.ode/settings.json says so.')
    const h = html({ ...running, autoDiagnostics: { on: true, source: 'user', user: true, level: 'warnings', levelSource: 'user', userLevel: 'warnings' } })
    expect(h).toContain('data-testid="ls-level"')
    expect(h).toMatch(/aria-checked="true"[^>]*data-testid="ls-level-warnings"/)
    expect(h).toMatch(/aria-checked="false"[^>]*data-testid="ls-level-errors"/)
    expect(h).not.toContain('ls-level-source')
    const locked = html({ ...running, autoDiagnostics: { on: true, source: 'user', level: 'warnings', levelSource: 'env' } })
    expect(locked).toMatch(/<button[^>]*disabled=""[^>]*data-testid="ls-level-errors"/)
    expect(locked).toContain('data-testid="ls-level-source"')
  })
  it('reads in Chinese', () => {
    setLangPref('zh-CN')
    const d = levelText({ on: true, source: 'user', level: 'errors', levelSource: 'default' })
    expect(d.label).toBe('报告')
    expect(d.options.map((o) => o.label)).toEqual(['错误', '错误和警告'])
    const h = html(running)
    expect(h).toContain('同一步里的多次编辑会在最后一次之后一起检查')
  })
})
