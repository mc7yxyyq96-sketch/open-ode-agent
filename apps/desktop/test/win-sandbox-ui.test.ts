// BL-209: the Sandbox page and composer chip on Windows (no OS sandbox), including a saved mode that can't start.
import type { SandboxResponse } from '@ode/server'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'
import { backendStatus, defaultOff, workspaceTightened, modeUnusable, recommendedMode, sandboxChip, sandboxFallback, sandboxText } from '../src/renderer/src/lib/sandbox'

// what GET /api/sandbox says on Windows (core's detectSandbox({ platform: 'win32' }))
const WIN_SUPPORT: SandboxResponse['support'] = {
  available: false,
  backend: 'none',
  reason: 'Windows has no OS sandbox for the agent yet',
  fix: 'Keep the sandbox Off (/sandbox full): approvals still apply, and the agent asks before each command unless you allowed it. For a real sandbox, run the Ode Agent CLI inside WSL2 (Linux), where bubblewrap works.',
}
const OFF = { mode: 'full' as const, network: false, writableRoots: [] }
const winFresh: SandboxResponse = {
  policy: OFF,
  source: 'default',
  default: { mode: 'full', reason: WIN_SUPPORT.reason, fix: WIN_SUPPORT.fix },
  user: {},
  support: WIN_SUPPORT,
  settingsFile: 'C:\\Users\\me\\.ode\\settings.json',
}
// the user's report: workspace-write saved (network on) on Windows
const winSaved: SandboxResponse = {
  ...winFresh,
  source: 'settings',
  user: { mode: 'workspace-write', network: true },
  fallback: { from: 'workspace-write', reason: WIN_SUPPORT.reason!, fix: WIN_SUPPORT.fix },
}
const linux: SandboxResponse = {
  policy: { mode: 'workspace-write', network: false, writableRoots: ['/w'] },
  source: 'default',
  default: { mode: 'workspace-write' },
  user: {},
  support: { available: true, backend: 'bubblewrap', path: '/usr/bin/bwrap' },
  settingsFile: '/home/me/.ode/settings.json',
}

afterEach(() => _resetLocale({ pref: 'en' }))

describe('BL-209: Windows sandbox UI', () => {
  it('recommends Off on Windows and workspace write where the sandbox works; sandboxed modes can’t be picked on Windows', () => {
    expect(recommendedMode(winFresh)).toBe('full')
    expect(recommendedMode(linux)).toBe('workspace-write')
    expect(modeUnusable(winFresh, 'workspace-write')).toBe(true)
    expect(modeUnusable(winFresh, 'read-only')).toBe(true)
    expect(modeUnusable(winFresh, 'full')).toBe(false)
    expect(modeUnusable(linux, 'workspace-write')).toBe(false)
    // Linux without bwrap: still pickable (installing bwrap fixes it), just not recommended
    const noBwrap = { ...linux, support: { available: false, backend: 'bubblewrap' as const, reason: 'bubblewrap (bwrap) is not installed' } }
    expect(recommendedMode(noBwrap)).toBe('full')
    expect(modeUnusable(noBwrap, 'workspace-write')).toBe(false)
  })

  it('a fresh Windows install: Off by default, the reason in app words (Off, WSL2), no "full"', () => {
    _resetLocale({ pref: 'en' })
    expect(sandboxFallback(winFresh)).toBeUndefined()
    const off = defaultOff(winFresh)!
    expect(off.reason).toBe('Windows has no OS sandbox for the agent yet')
    expect(off.fix).toMatch(/^Keep the sandbox Off: approvals still apply/)
    expect(off.fix).toMatch(/WSL2 \(Linux\)/)
    expect(off.fix).not.toMatch(/\/sandbox full|"full"/)
  })

  it('saved-but-unusable: a fallback notice (not "every command will fail") and a warning chip', () => {
    _resetLocale({ pref: 'en' })
    expect(sandboxFallback(winSaved)).toEqual({ from: 'workspace-write', reason: 'Windows has no OS sandbox for the agent yet' })
    // Off here is the fallback, not a stricter workspace setting
    expect(workspaceTightened(winSaved)).toBeUndefined()
    const chip = sandboxChip(winSaved)!
    expect(chip).toMatchObject({ label: 'Sandbox off', tone: 'warn' })
    expect(chip.title).toMatch(/can’t start here \(Windows has no OS sandbox for the agent yet\)\. Commands run without it and ask you first/)
  })

  it('reads in Chinese: reasons, fixes, the fallback notice and the one-click fix', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(sandboxText(WIN_SUPPORT.reason)).toBe('Windows 上暂时没有可供智能体使用的系统沙箱')
    expect(sandboxText(WIN_SUPPORT.fix)).toMatch(/^请保持沙箱为“关闭”.*WSL2（Linux）/)
    // v0.2.0 servers sent the old English text; it reads in Chinese too
    expect(sandboxText('no OS sandbox on Windows yet')).toBe('Windows 上暂时没有可供智能体使用的系统沙箱')
    expect(sandboxText('Use sandbox mode "full" with approvals, or run the agent inside WSL2 where bubblewrap works.')).toMatch(/关闭/)
    expect(sandboxText('bubblewrap (bwrap) is not installed')).toBe('没有安装 bubblewrap（bwrap）')
    expect(sandboxText("bubblewrap can't create a sandbox here: setting up uid map: Permission denied")).toBe('bubblewrap 无法在这里创建沙箱：setting up uid map: Permission denied')
    expect(sandboxText('something new')).toBe('something new')
    const st = backendStatus(WIN_SUPPORT)
    expect(st.title).toBe('此系统没有操作系统沙箱')
    expect(st.detail).toBe('Windows 上暂时没有可供智能体使用的系统沙箱')
    expect(defaultOff(winFresh)!.reason).toBe('Windows 上暂时没有可供智能体使用的系统沙箱')
    expect(sandboxChip(winSaved)!.title).toMatch(/无法启动（Windows 上暂时没有可供智能体使用的系统沙箱）/)
    expect(zhCN['Use Off (ask me every time)']).toBe('使用 关闭（每次都问我）')
    expect(zhCN['The sandbox you picked can’t start on this machine']).toBeTruthy()
    expect(zhCN['You saved “{mode}”, but {reason}. So commands don’t all fail, they run without the sandbox for now, and the agent asks before every command, even in Auto mode.']).toMatch(/每条命令都会先问你/)
  })
})
