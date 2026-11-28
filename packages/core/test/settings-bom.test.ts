import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSettings } from '../src'
import { listHooks } from '../src/hooks/inventory'
import { changeRuleFile } from '../src/permission/rules-file'
import { decodeSettingsText } from '../src/settings-text'

const BOM8 = Buffer.from([0xef, 0xbb, 0xbf])
const utf16le = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])
const utf16be = (s: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, 'utf16le').swap16()])

function dirs() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbom-')))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'proj')
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  fs.mkdirSync(path.join(cwd, '.ode'), { recursive: true })
  return { home, cwd }
}

describe('settings files saved with a BOM (Windows Notepad / PowerShell 5)', () => {
  it('decodes UTF-8 BOM, UTF-16 LE / BE BOM and plain UTF-8', () => {
    const j = '{"a":"中文"}'
    expect(decodeSettingsText(Buffer.concat([BOM8, Buffer.from(j)]))).toBe(j)
    expect(decodeSettingsText(utf16le(j))).toBe(j)
    expect(decodeSettingsText(utf16be(j))).toBe(j)
    expect(decodeSettingsText(Buffer.from(j))).toBe(j)
  })

  it('loadSettings reads a ~/.ode/settings.json with a UTF-8 BOM instead of refusing to start', () => {
    const { home, cwd } = dirs()
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), Buffer.concat([BOM8, Buffer.from('{"permissions":{"deny":["Bash(rm -rf *)"]}}')]))
    expect(() => JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toThrow()
    expect(loadSettings(cwd, home).permissions?.deny).toContain('Bash(rm -rf *)')
  })

  it('loadSettings reads a project .ode/settings.json saved as UTF-16 by PowerShell 5', () => {
    const { home, cwd } = dirs()
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), utf16le('{"permissions":{"allow":["Read"]}}\r\n'))
    expect(loadSettings(cwd, home).permissions?.allow).toContain('Read')
  })

  it('still reports JSON that is really broken', () => {
    const { home, cwd } = dirs()
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), Buffer.concat([BOM8, Buffer.from('{"permissions":')]))
    expect(() => loadSettings(cwd, home)).toThrow(/Invalid JSON/)
  })

  it('adding a rule to a BOM file works and keeps the existing rules', () => {
    const { cwd } = dirs()
    const f = path.join(cwd, '.ode', 'settings.local.json')
    fs.writeFileSync(f, Buffer.concat([BOM8, Buffer.from('{"permissions":{"allow":["Read"]}}')]))
    expect(changeRuleFile(f, [{ op: 'add', list: 'deny', rule: 'WebFetch' }])).toBe(true)
    const s = JSON.parse(fs.readFileSync(f, 'utf8'))
    expect(s.permissions.allow).toEqual(['Read'])
    expect(s.permissions.deny).toEqual(['WebFetch'])
  })

  it('listHooks sees hooks in a BOM settings file', () => {
    const { home, cwd } = dirs()
    const hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] }
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), Buffer.concat([BOM8, Buffer.from(JSON.stringify({ hooks }))]))
    expect(listHooks(cwd, home).hooks.map((h) => h.command)).toContain('echo hi')
  })
})
