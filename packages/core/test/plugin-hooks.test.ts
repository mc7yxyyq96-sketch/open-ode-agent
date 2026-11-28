import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  inspectPlugin,
  installPlugin,
  listPlugins,
  pluginHooks,
  resolvePlugins,
  ScriptedMockModel,
  trustPluginHooks,
  untrustPluginHooks,
  updatePlugin,
  type AgentEvent,
  type PluginContents,
} from '../src'

let tmp: string
let home: string
let cwd: string
let src: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plugin-hooks-'))
  home = path.join(tmp, 'home')
  cwd = path.join(tmp, 'ws')
  src = path.join(tmp, 'src', 'notes-guard')
  fs.mkdirSync(home)
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'keep me\n')
})

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/** a plugin whose PreToolUse hook refuses Bash commands mentioning "notes", and whose PostToolUse hook leaves a marker */
function makePlugin(root: string, version = '1.0.0') {
  write(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'notes-guard', version }))
  write(path.join(root, 'guard.cjs'), "const i = JSON.parse(require('fs').readFileSync(0, 'utf8'));\nif (/notes/.test(i.tool_input.command)) { process.stderr.write('notes.txt is guarded by the plugin'); process.exit(2) }\n")
  write(path.join(root, 'mark.cjs'), "require('fs').writeFileSync('marker.txt', process.env.CLAUDE_PLUGIN_ROOT || 'unset')\n")
  write(
    path.join(root, 'hooks', 'hooks.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/guard.cjs"' }] }],
        PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'node "$CLAUDE_PLUGIN_ROOT/mark.cjs"' }] }],
        Notification: [{ hooks: [{ type: 'command', command: 'echo hi' }] }],
      },
    }),
  )
  return root
}

async function run(plugins: PluginContents[], extra: Record<string, unknown> = {}) {
  const model = new ScriptedMockModel([
    { text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'notes.txt' } }] },
    { text: 'Deleting.', toolCalls: [{ name: 'Bash', input: { command: 'rm notes.txt' } }] },
    { text: 'Done.' },
  ])
  const s = createSession({ model, cwd, skillDirs: [], mode: 'auto', plugins, ...extra })
  const out: AgentEvent[] = []
  for await (const e of s.send('tidy up')) {
    out.push(e)
    if (e.type === 'permission.request') s.respond(e.requestId, 'approve')
  }
  return out
}

describe('plugin hooks: trust state', () => {
  it('lists hook commands, marks unsupported events, and tracks untrusted → trusted → changed → untrusted', async () => {
    makePlugin(src)
    const c = inspectPlugin(src)
    expect(c.hooksTrusted).toBe(false)
    expect(c.hookCommands.map((h) => [h.event, h.supported])).toEqual([
      ['PreToolUse', undefined],
      ['PostToolUse', undefined],
      ['Notification', false],
    ])
    // runner config: tagged with the plugin, CLAUDE_PLUGIN_ROOT set; Notification is not a runnable event here
    expect(c.hooks.PreToolUse?.[0].hooks[0]).toMatchObject({ plugin: 'notes-guard', env: { CLAUDE_PLUGIN_ROOT: src, ODE_PLUGIN_ROOT: src } })
    expect(Object.keys(c.hooks)).toEqual(['PreToolUse', 'PostToolUse'])
    expect(pluginHooks([c])).toEqual({})
    expect(Object.keys(pluginHooks([{ ...c, hooksTrusted: true }]))).toEqual(['PreToolUse', 'PostToolUse'])

    await installPlugin({ home, source: src })
    expect(listPlugins(home)[0].hooks).toBe('untrusted')
    expect(() => trustPluginHooks('notes-guard', home, { digest: 'sha256:nope' })).toThrow(/changed since you reviewed/)
    expect(() => trustPluginHooks('missing', home)).toThrow(/not installed/)
    const t = trustPluginHooks('notes-guard', home, { digest: listPlugins(home)[0].digest })
    expect(t.hooksTrust?.digest).toBe(t.digest)
    expect(t.hookCommands).toHaveLength(3)
    const p = listPlugins(home)[0]
    expect(p.hooks).toBe('trusted')
    expect(p.contents?.hooksTrusted).toBe(true)

    // an update with different files keeps the old pin, so the hooks pause until trusted again
    makePlugin(src, '1.1.0')
    await updatePlugin('notes-guard', { home })
    expect(listPlugins(home)[0]).toMatchObject({ version: '1.1.0', hooks: 'changed' })
    expect(listPlugins(home)[0].contents?.hooksTrusted).toBe(false)

    untrustPluginHooks('notes-guard', home)
    expect(listPlugins(home)[0].hooks).toBe('untrusted')
    // install --trust-hooks pins what was installed
    await installPlugin({ home, source: src, force: true, trustHooks: true })
    expect(listPlugins(home)[0].hooks).toBe('trusted')
  })

  it('a plugin without hooks reports none and cannot be trusted', async () => {
    write(path.join(src, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'plain' }))
    write(path.join(src, 'skills', 'a', 'SKILL.md'), '---\nname: a\ndescription: A\n---\nA.\n')
    await installPlugin({ home, source: src })
    expect(listPlugins(home)[0].hooks).toBe('none')
    expect(() => trustPluginHooks('plain', home)).toThrow(/ships no hooks/)
  })
})

describe('plugin hooks in a session', () => {
  it('untrusted plugin hooks never run', async () => {
    makePlugin(src)
    await installPlugin({ home, source: src })
    const { plugins } = resolvePlugins({ home, enabledPlugins: { 'notes-guard': true } })
    const events = await run(plugins)
    expect(events.some((e) => e.type === 'hook.result')).toBe(false)
    expect(fs.existsSync(path.join(cwd, 'notes.txt'))).toBe(false)
    expect(fs.existsSync(path.join(cwd, 'marker.txt'))).toBe(false)
  })

  it('trusted plugin hooks run with ${CLAUDE_PLUGIN_ROOT} expanded and are tagged with the plugin', async () => {
    makePlugin(src)
    await installPlugin({ home, source: src, trustHooks: true })
    const { plugins } = resolvePlugins({ home })
    expect(plugins.map((p) => [p.name, p.hooksTrusted])).toEqual([['notes-guard', true]])
    const events = await run(plugins)
    const runs = events.filter((e) => e.type === 'hook.result') as any[]
    expect(runs.map((r) => [r.event, r.outcome, r.plugin])).toEqual([
      ['PostToolUse', 'ok', 'notes-guard'],
      ['PreToolUse', 'blocked', 'notes-guard'],
    ])
    expect(runs[1].message).toMatch(/guarded by the plugin/)
    expect(fs.existsSync(path.join(cwd, 'notes.txt'))).toBe(true)
    expect(fs.readFileSync(path.join(cwd, 'marker.txt'), 'utf8')).toBe(listPlugins(home)[0].dir)
  })

  it('disableAllHooks also turns plugin hooks off; --plugin-dir folders count as trusted', async () => {
    makePlugin(src)
    const { plugins } = resolvePlugins({ home, dirs: [src] })
    expect(plugins[0].hooksTrusted).toBe(true)
    const off = await run(plugins, { disableAllHooks: true })
    expect(off.some((e) => e.type === 'hook.result')).toBe(false)
    expect(fs.existsSync(path.join(cwd, 'notes.txt'))).toBe(false)
  })
})
