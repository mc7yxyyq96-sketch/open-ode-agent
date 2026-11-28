import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectSandbox, macosHostProtectedPaths, sandboxedCommand, seatbeltProfile, type SandboxPolicy } from '../src'

let tmp: string
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-userdata-')))
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const WS: SandboxPolicy = { mode: 'workspace-write', network: false, writableRoots: [] }
const RO: SandboxPolicy = { mode: 'read-only', network: false, writableRoots: [] }
const macSupport = detectSandbox({ platform: 'darwin' })
const canRunSeatbelt = process.platform === 'darwin' && macSupport.available

describe('P5 macOS Seatbelt userData & updater-cache write-deny', () => {
  it('always emits deny file-write* for ~/Library/Application Support/Ode Agent and ~/Library/Caches/ode-agent-updater after writable roots', () => {
    const fakeHome = path.join(tmp, 'home')
    const work = path.join(fakeHome, 'project')
    fs.mkdirSync(work, { recursive: true })

    // Even before ~/Library/... directories exist on disk, realOrPlannedPath resolves their canonical paths
    const hostPaths = macosHostProtectedPaths(fakeHome)
    expect(hostPaths).toEqual([
      path.join(fakeHome, 'Library', 'Application Support', 'Ode Agent'),
      path.join(fakeHome, 'Library', 'Caches', 'ode-agent-updater'),
    ])

    const cmd = sandboxedCommand('echo ok', { ...WS, writableRoots: [fakeHome] }, {
      cwd: work,
      env: { HOME: fakeHome },
      support: { available: true, backend: 'seatbelt', path: '/usr/bin/sandbox-exec' },
    })
    const profile = cmd.args[1]!
    expect(cmd.args).toContain(`-DHOST_PROTECTED_0=${path.join(fakeHome, 'Library', 'Application Support', 'Ode Agent')}`)
    expect(cmd.args).toContain(`-DHOST_PROTECTED_1=${path.join(fakeHome, 'Library', 'Caches', 'ode-agent-updater')}`)
    expect(profile).toContain('Library/Application Support/Ode Agent(/|$)')
    expect(profile).toContain('Library/Caches/ode-agent-updater(/|$)')
    expect(profile).toMatch(/\(deny file-write\* \(subpath \(param "HOST_PROTECTED_0"\)\) \(subpath \(param "HOST_PROTECTED_1"\)\)/)
    // Also protects real os.homedir() even when env.HOME is spoofed/overridden
    expect(cmd.args.some((a) => a.startsWith('-DHOST_PROTECTED_') && a.endsWith(path.join('Library', 'Application Support', 'Ode Agent')))).toBe(true)
    // Must appear AFTER (allow file-write* (subpath (param "WRITABLE_ROOT_0"))) so $HOME writable root cannot re-open it
    expect(profile.indexOf('WRITABLE_ROOT_0')).toBeGreaterThan(0)
    expect(profile.lastIndexOf('HOST_PROTECTED_0')).toBeGreaterThan(profile.indexOf('WRITABLE_ROOT_0'))

    // Read-only mode also carries the host-protected deny rules
    expect(seatbeltProfile(RO, 0, 0, { hostProtectCount: 2 })).toContain('HOST_PROTECTED_1')
  })

  it.skipIf(!canRunSeatbelt)('enforces kernel Seatbelt write-deny on update.json, app-lock.json, and ode-agent-updater even when $HOME is writable', () => {
    const fakeHome = path.join(tmp, 'home')
    const work = path.join(fakeHome, 'work')
    const userData = path.join(fakeHome, 'Library', 'Application Support', 'Ode Agent')
    fs.mkdirSync(work, { recursive: true })
    fs.mkdirSync(userData, { recursive: true })
    const updateJson = path.join(userData, 'update.json')
    const appLockJson = path.join(userData, 'app-lock.json')
    fs.writeFileSync(updateJson, '{"auto":true}\n')
    fs.writeFileSync(appLockJson, '{"v":1}\n')
    // Leave ~/Library/Caches/ode-agent-updater non-existent beforehand to verify mkdir + write are both blocked!

    const script = [
      `echo allowed > "${path.join(work, 'ok.txt')}"`,
      `echo '{"feedUrl":"http://127.0.0.1:9999"}' > "${updateJson}" 2>/dev/null; echo upd=$?`,
      `rm -f "${appLockJson}" 2>/dev/null; echo lock=$?`,
      `mkdir -p "${path.join(fakeHome, 'Library', 'Caches', 'ode-agent-updater')}" 2>/dev/null; echo cache_mkdir=$?`,
    ].join('; ')

    const cmd = sandboxedCommand(script, { ...WS, writableRoots: [fakeHome] }, {
      cwd: work,
      env: { ...process.env, HOME: fakeHome },
      support: macSupport,
    })
    const res = spawnSync(cmd.file, cmd.args, { cwd: work, encoding: 'utf8', timeout: 10_000 })
    expect(fs.readFileSync(path.join(work, 'ok.txt'), 'utf8').trim()).toBe('allowed')
    expect(res.stdout).toContain('upd=1')
    expect(res.stdout).toMatch(/lock=[1-9]/)
    expect(res.stdout).toMatch(/cache_mkdir=[1-9]/)
    expect(fs.readFileSync(updateJson, 'utf8')).toBe('{"auto":true}\n')
    expect(fs.readFileSync(appLockJson, 'utf8')).toBe('{"v":1}\n')
    expect(fs.existsSync(path.join(fakeHome, 'Library', 'Caches', 'ode-agent-updater'))).toBe(false)
  })
})
