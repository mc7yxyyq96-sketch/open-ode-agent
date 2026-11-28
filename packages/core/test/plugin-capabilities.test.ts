import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  capabilitiesFromContents,
  hasCapabilitySignal,
  tryInspectCapabilities,
} from '../src'

const write = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, t)
}

function plugin(dir: string, name: string, version = '1.0.0') {
  write(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version, description: `${name} helpers` }))
  write(path.join(dir, 'skills', 'main', 'SKILL.md'), `---\nname: main\ndescription: ${name} skill\n---\nUse it.\n`)
  write(path.join(dir, 'commands', 'go.md'), `---\ndescription: Run it\n---\n# go\n`)
  write(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'echo', args: ['hi'] } } }))
  write(path.join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } }))
}


let tmp: string
let home: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-caps-'))
  home = path.join(tmp, 'home')
  fs.mkdirSync(home)
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('BL-387b plugin capabilities', () => {
  it('shapes capabilities from inspected contents', () => {
    const dir = path.join(tmp, 'p')
    plugin(dir, 'shop')
    const caps = tryInspectCapabilities(dir)!
    expect(caps.inspected).toBe(true)
    expect(caps.skills).toBe(1)
    expect(caps.commands).toBe(1)
    expect(caps.mcp).toBe(1)
    expect(caps.hooks).toBeGreaterThanOrEqual(1)
    expect(caps.skillNames).toContain('main')
    expect(hasCapabilitySignal(caps)).toBe(true)
    expect(capabilitiesFromContents({ name: 'x', skills: [], commands: [], agents: [], mcpServers: {}, hookCommands: [], hasHooks: false }).inspected).toBe(true)
  })


})
