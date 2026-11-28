import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { permissionRuleSources } from '../src/permission-helpers'

// ~/.ode/settings.json saved by Windows Notepad (UTF-8 BOM) or PowerShell 5 (UTF-16 LE with a BOM)
const enc = {
  'UTF-8 BOM': (s: string) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s)]),
  'UTF-16 LE BOM': (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]),
}

function homeWith(content: Buffer) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sboms-')))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  const file = path.join(home, '.ode', 'settings.json')
  fs.writeFileSync(file, content)
  return { home, file }
}

describe.each(Object.entries(enc))('server reads a settings.json saved with a %s', (_k, encode) => {

  it('rules from that file are shown as coming from it, not from this chat', () => {
    const { file } = homeWith(encode('{"permissions":{"deny":["Bash(rm -rf *)"]}}'))
    const out = permissionRuleSources({ deny: ['Bash(rm -rf *)'] }, [{ source: 'user', path: file }])
    expect(out).toEqual([expect.objectContaining({ rule: 'Bash(rm -rf *)', source: 'user' })])
  })
})
