import { describe, expect, it } from 'vitest'
import type { McpPresetView, McpResponse } from '@ode/server'
import { catalogCounts, catalogStatus, filterPresets, healthSummary, presetKeyFields, runnerOk } from '../src/renderer/src/lib/mcp-catalog'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const pv = (o: Partial<McpPresetView> & Pick<McpPresetView, 'id'>): McpPresetView => ({
  server: o.id,
  name: o.id,
  description: '',
  package: `pkg-${o.id}`,
  version: '1.0.0',
  license: 'MIT',
  homepage: 'https://github.com/x/y',
  options: [],
  enabled: false,
  custom: false,
  values: {},
  category: 'web',
  runner: 'npx',
  access: 'Reads web pages',
  ...o,
})
const live = (name: string, status: McpResponse['servers'][number]['status'], tools = 0): McpResponse['servers'][number] => ({
  name,
  target: 'x',
  status,
  tools: Array.from({ length: tools }, (_, i) => ({ name: `mcp__${name}__t${i}`, tool: `t${i}`, description: '' })),
})

describe('MCP catalog helpers (BL-383 / BL-383b / BL-383c)', () => {
  it('filters by category and text', () => {
    const list = [pv({ id: 'a', category: 'browser', name: 'Playwright' }), pv({ id: 'b', category: 'time', description: 'time zones' }), pv({ id: 'c', category: 'web' })]
    expect(filterPresets(list, 'browser', '').map((p) => p.id)).toEqual(['a'])
    expect(filterPresets(list, '', 'ZONES').map((p) => p.id)).toEqual(['b'])
    expect(filterPresets(list, '', 'pkg-c').map((p) => p.id)).toEqual(['c'])
    expect(filterPresets(list, '', '').length).toBe(3)
  })

  it('status: testing > missing runner > needs key > live state > last test > added / not added', () => {
    const p = pv({ id: 'git', runner: 'uvx', enabled: true })
    expect(catalogStatus(p, { runnerOk: true, checking: true }).tone).toBe('busy')
    expect(catalogStatus(p, { runnerOk: false })).toEqual({ tone: 'warn', label: 'Needs uv (uvx)' })
    expect(catalogStatus(pv({ id: 'x' }), { runnerOk: false }).label).toBe('Needs Node.js (npx)')
    expect(catalogStatus(pv({ id: 'gh', runner: 'http' }), { runnerOk: false }).label).toBe('Needs a network')
    expect(catalogStatus(pv({ id: 'gh', needsKey: true, hasKey: false }), { runnerOk: true }).label).toBe('Needs a key')
    expect(catalogStatus(pv({ id: 'gh', needsKey: true, hasKey: true, enabled: true }), { runnerOk: true }).label).toBe('Added')
    expect(catalogStatus(p, { runnerOk: true, live: live('git', 'connected', 14) })).toEqual({ tone: 'ok', label: '{n} tools · running', vars: { n: 14 } })
    expect(catalogStatus(p, { runnerOk: true, live: live('git', 'failed') }).tone).toBe('err')
    expect(catalogStatus(p, { runnerOk: true }).label).toBe('Added')
    expect(catalogStatus({ ...p, custom: true }, { runnerOk: true }).label).toBe('Added (edited by hand)')
    const off = pv({ id: 'time' })
    expect(catalogStatus(off, { runnerOk: true }).label).toBe('Not added')
    expect(catalogStatus(off, { runnerOk: true, check: { id: 'time', ok: true, ms: 1231, tools: [{ tool: 'a', description: '' }], target: '' } })).toEqual({
      tone: 'ok',
      label: 'Works · {n} tools · {s} s',
      vars: { n: 1, s: '1.2' },
    })
    expect(catalogStatus(off, { runnerOk: true, check: { id: 'time', ok: false, ms: 10, tools: [], target: '', error: 'boom' } }).tone).toBe('err')
    expect(catalogStatus(off, { runnerOk: true, live: live('time', 'connected', 3) }).label).toBe('Not added')
  })

  it('counts added, running and keyed servers; runner check includes http', () => {
    const list = [pv({ id: 'a', enabled: true }), pv({ id: 'b', enabled: true, needsKey: true }), pv({ id: 'c', needsKey: true })]
    expect(catalogCounts(list, [live('a', 'connected', 2), live('b', 'failed'), live('c', 'connected')])).toEqual({ total: 3, added: 2, running: 1, keyed: 2, workspaceOff: 0 })
    expect(runnerOk(pv({ id: 'u', runner: 'uvx' }), { npx: true, uvx: false })).toBe(false)
    expect(runnerOk(pv({ id: 'n' }), { npx: true, uvx: false })).toBe(true)
    expect(runnerOk(pv({ id: 'h', runner: 'http' }), { npx: false, uvx: false })).toBe(true)
  })


  it('workspace-off status and multi-secret key fields', () => {
    expect(catalogStatus(pv({ id: 'slack', enabled: true, workspaceOff: true }), { runnerOk: true }).label).toBe('Off in this folder')
    const slack = pv({
      id: 'slack',
      needsKey: true,
      hasKey: false,
      secrets: [
        { vaultId: 'cx_slack_bot', env: 'SLACK_BOT_TOKEN', label: 'Slack bot token (xoxb-…)' },
        { vaultId: 'cx_slack_team', env: 'SLACK_TEAM_ID', label: 'Slack team ID (T…)' },
      ],
    })
    expect(presetKeyFields(slack)).toHaveLength(2)
    expect(healthSummary([{ ok: true, ms: 1, at: 'a' }, { ok: false, ms: 2, at: 'b', error: 'x' }, { ok: true, ms: 3, at: 'c' }], 2)).toEqual([
      { ok: false, ms: 2, at: 'b', error: 'x' },
      { ok: true, ms: 3, at: 'c' },
    ])
    expect(catalogCounts([pv({ id: 'a', enabled: true, workspaceOff: true })], [])).toMatchObject({ workspaceOff: 1, running: 0 })
  })

  it('every status and category label has a zh entry', () => {
    for (const k of [
      'Testing…',
      'Needs uv (uvx)',
      'Needs Node.js (npx)',
      'Needs a network',
      'Needs a key',
      '{n} tools · running',
      'Failed to start',
      'Starting…',
      'Works · {n} tools · {s} s',
      'Test failed',
      'Added (edited by hand)',
      'Added',
      'Not added',
      'Browser',
      'Docs',
      'Web',
      'Memory',
      'Thinking',
      'Developer',
      'Date & time',
      'Clock & time zones',
      'Test all',
      'remote HTTP',
      '{n} need a key',
      'Tested {ok} ok · {failed} failed · {skipped} need a key',
      'Key saved for {name} (kept in the OS keychain)',
      'Key removed for {name}',
      'Remove key',
      'GitHub personal access token',
      'Brave Search API key',
      'GitHub',
      'Brave Search',
      'Well-known MCP servers, one click to add. Versions are pinned; keyed servers keep the key in the vault, never in settings. Every tool call still asks first.',
      'Talks to api.github.com as you',
      'Sends search queries to Brave',
      'Official GitHub remote MCP: issues, PRs, repos and code search over HTTPS. Needs a personal access token (same key as the GitHub connector). The token stays in the vault — settings only store ${GITHUB_TOKEN}.',
      'Reference MCP server for Brave Search (web and local). Needs a Brave Search API key (same key as the Web connector when the engine is Brave). The key stays in the vault — settings only store ${BRAVE_API_KEY}.',
      'Off in this folder',
      'Enable here',
      'Off for this folder: {name}',
      'On for this folder: {name}',
      '{n} off in this folder',
      'Turn off for this project folder without removing it globally',
      'Recent tests',
      'Last {n} tests',
      'Slack',
      'Slack bot token (xoxb-…)',
      'Slack team ID (T…)',
      'Talks to Slack as your bot',
      'Reference MCP server for Slack: channels, messages, reactions and user profiles. Needs a bot token (xoxb-…) and team id (T…). Both stay in the vault — settings only store ${SLACK_BOT_TOKEN} and ${SLACK_TEAM_ID}.',
      'Start each server once, list its tools, stop it',
    ])
      expect(ZH_CN[k], k).toBeTruthy()
  })
})
