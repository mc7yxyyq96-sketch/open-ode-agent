import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyWorkspaceMcpOff,
  cleanWorkspaceMcpOffList,
  readWorkspaceMcpOff,
  setWorkspaceMcpOff,
  setWorkspaceMcpServerOff,
  WorkspaceMcpOffError,
} from '../src'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ws-off-'))

describe('BL-383c workspace MCP off', () => {
  it('stores mcp.off in project settings.local.json and applies disabled without dropping config', () => {
    const cwd = tmp()
    expect(readWorkspaceMcpOff(cwd)).toEqual([])
    expect(setWorkspaceMcpServerOff(cwd, 'slack', true)).toEqual(['slack'])
    expect(setWorkspaceMcpServerOff(cwd, 'github', true)).toEqual(['github', 'slack'])
    const local = JSON.parse(fs.readFileSync(path.join(cwd, '.ode', 'settings.local.json'), 'utf8'))
    expect(local.mcp.off).toEqual(['github', 'slack'])
    expect(setWorkspaceMcpServerOff(cwd, 'slack', false)).toEqual(['github'])
    expect(readWorkspaceMcpOff(cwd)).toEqual(['github'])
    expect(setWorkspaceMcpOff(cwd, [])).toEqual([])
    expect(JSON.parse(fs.readFileSync(path.join(cwd, '.ode', 'settings.local.json'), 'utf8')).mcp).toBeUndefined()

    const servers: Record<string, { command: string; args: string[]; disabled?: boolean }> = {
      slack: { command: 'npx', args: ['-y', 'x'] },
      time: { command: 'uvx', args: ['mcp-server-time'] },
    }
    expect(applyWorkspaceMcpOff(servers, ['slack'])).toEqual({
      slack: { command: 'npx', args: ['-y', 'x'], disabled: true },
      time: { command: 'uvx', args: ['mcp-server-time'] },
    })
    expect(servers.slack.disabled).toBeUndefined() // original untouched
  })

  it('refuses bad names', () => {
    expect(() => cleanWorkspaceMcpOffList('x')).toThrow(WorkspaceMcpOffError)
    expect(() => cleanWorkspaceMcpOffList(['../x'])).toThrow(WorkspaceMcpOffError)
    expect(cleanWorkspaceMcpOffList([' slack ', 'Slack', 'slack'])).toEqual(['Slack', 'slack'])
  })
})
