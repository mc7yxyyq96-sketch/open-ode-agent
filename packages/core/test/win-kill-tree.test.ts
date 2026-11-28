// BL-211: Windows leftovers that don't need a Windows machine — killing a whole process tree, and a Bash tool
// description that names the shell commands really run in (Git Bash or PowerShell).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bashShellSentence, killCommandTree, killProcessTree, setShellForTests } from '../src'
import { bashTool, bashToolDescription } from '../src/tools/bash'

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../src', p), 'utf8')
const PS = { kind: 'powershell' as const, file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] }
const GITBASH = { kind: 'bash' as const, file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-c'] }
const BASH = { kind: 'bash' as const, file: 'bash', args: ['-c'] }

describe('BL-211 killProcessTree', () => {
  it('Windows: taskkill /T /F on the pid, never process.kill(-pid)', () => {
    const calls: [string, string[]][] = []
    const kills: [number, string][] = []
    const how = killProcessTree(4321, 'SIGTERM', { platform: 'win32', spawn: (f, a) => (calls.push([f, a]), { on: () => undefined }), kill: (p, s) => void kills.push([p, s]) })
    expect(how).toBe('taskkill')
    expect(calls).toEqual([['taskkill', ['/pid', '4321', '/T', '/F']]])
    expect(kills).toEqual([])
  })
  it('Windows: when taskkill fails to start, ends the pid itself', () => {
    const kills: [number, string][] = []
    let onError: ((e: Error) => void) | undefined
    killProcessTree(77, 'SIGKILL', { platform: 'win32', spawn: () => ({ on: (_e, cb) => void (onError = cb) }), kill: (p, s) => void kills.push([p, s]) })
    onError!(new Error('ENOENT'))
    expect(kills).toEqual([[77, 'SIGKILL']])
    expect(killProcessTree(78, 'SIGKILL', { platform: 'win32', spawn: () => { throw new Error('nope') }, kill: (p, s) => void kills.push([p, s]) })).toBe('pid')
    expect(kills.at(-1)).toEqual([78, 'SIGKILL'])
  })
  it('POSIX: signals the process group, then the pid, then reports gone', () => {
    const kills: [number, string][] = []
    expect(killProcessTree(10, 'SIGTERM', { platform: 'linux', kill: (p, s) => void kills.push([p, s]) })).toBe('group')
    expect(kills).toEqual([[-10, 'SIGTERM']])
    const noGroup = (p: number, s: string) => {
      if (p < 0) throw new Error('ESRCH')
      kills.push([p, s])
    }
    expect(killProcessTree(11, 'SIGKILL', { platform: 'darwin', kill: noGroup })).toBe('pid')
    expect(kills.at(-1)).toEqual([11, 'SIGKILL'])
    expect(killProcessTree(12, 'SIGKILL', { platform: 'linux', kill: () => { throw new Error('ESRCH') } })).toBe('gone')
    expect(killProcessTree(undefined)).toBe('none')
  })
  it.skipIf(process.platform === 'win32')('POSIX: really stops a command and the child it started', async () => {
    const child = spawn('sh', ['-c', 'sleep 30 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const grandchild = await new Promise<number>((resolve) => child.stdout!.once('data', (d) => resolve(Number(String(d).trim()))))
    const closed = new Promise((r) => child.once('close', r))
    expect(killProcessTree(child.pid, 'SIGKILL')).toBe('group')
    await closed
    let alive = true
    for (let i = 0; i < 50 && alive; i++) {
      try {
        process.kill(grandchild, 0)
        await new Promise((r) => setTimeout(r, 20))
      } catch {
        alive = false
      }
    }
    expect(alive).toBe(false)
  })
  it('killCommandTree on Windows goes through taskkill; without a pid it kills the child object', () => {
    const killed: string[] = []
    killCommandTree({ pid: undefined, kill: (s) => (killed.push(String(s)), true) }, 'win32')
    expect(killed).toEqual(['SIGKILL'])
  })
  it('goal checks no longer rely on process.kill(-pid) alone on Windows', () => {
    const goal = read('goal/index.ts')
    expect(goal).toMatch(/killCommandTree\(child\)/)
    expect(goal).toMatch(/windowsHide: true/)
  })
})

describe('BL-211 Bash tool description names the real shell', () => {
  afterEach(() => setShellForTests(undefined))
  it('Linux / macOS: bash, as before', () => {
    expect(bashShellSentence(BASH, 'linux')).toBe('Run a shell command in the workspace with bash.')
    const d = bashToolDescription(BASH, 'darwin')
    expect(d).toMatch(/^Run a shell command in the workspace with bash\. Default timeout 120s/)
    expect(d).toMatch(/Do not use `&` or nohup/)
  })
  it('Windows with Git Bash: says Git Bash and how to write paths', () => {
    const d = bashToolDescription(GITBASH, 'win32')
    expect(d).toMatch(/with Git Bash \(bash on Windows/)
    expect(d).toMatch(/"C:\/Users\/me"/)
    expect(d).toMatch(/nohup/)
  })
  it('Windows without bash: says PowerShell and how it differs', () => {
    const d = bashToolDescription(PS, 'win32')
    expect(d).toMatch(/Windows PowerShell/)
    expect(d).toMatch(/no bash/)
    expect(d).toMatch(/no "&&"/)
    expect(d).toMatch(/Start-Process or Start-Job/)
    expect(d).not.toMatch(/with bash\./)
  })
  it('the tool reads the description when the tools are sent, so it follows the machine’s shell', () => {
    expect(typeof bashTool.description).toBe('string')
    expect(bashTool.description).toBe(bashToolDescription())
    // a forced shell (what findShell picked) shows up on this platform's wording
    setShellForTests(PS)
    expect(bashTool.description).toBe(bashToolDescription(PS))
  })
})
