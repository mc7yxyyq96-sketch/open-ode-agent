import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { installPlugin, listPlugins, parsePluginSource, pluginHookCommands, previewPlugin, updatePlugin, type InstallProgress } from '../src'

let tmp: string
let home: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plin-'))
  home = path.join(tmp, 'home')
  fs.mkdirSync(home)
})
const write = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, t)
}
function plugin(dir: string, version = '1.0.0') {
  write(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'shop-tools', version, description: 'Shop', requires: { env: ['SHOP_TOKEN_Z'] } }))
  write(path.join(dir, 'skills', 'restock', 'SKILL.md'), '---\nname: restock\ndescription: Plan restocking\n---\nbody\n')
  write(path.join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/fmt.sh' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo done' }, { type: 'prompt' }] }] } }))
  return dir
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { cwd, stdio: 'pipe' }).toString().trim()

describe('BL-080b plugin install progress and preview', () => {
  it('reports each step in order for a folder, and preview installs nothing', async () => {
    const src = plugin(path.join(tmp, 'src'))
    const pv = await previewPlugin({ home, source: src })
    expect(pv).toMatchObject({ name: 'shop-tools', version: '1.0.0', source: { type: 'path', path: src }, files: 3 })
    expect(pv.digest).toMatch(/^sha256:/)
    expect(pv.contents.skills.map((s) => s.name)).toEqual(['shop-tools:restock'])
    expect(pv.hookCommands).toEqual([
      { event: 'PostToolUse', matcher: 'Edit', command: '${CLAUDE_PLUGIN_ROOT}/fmt.sh' },
      { event: 'Stop', command: 'echo done' },
    ])
    expect(pv.installed).toBeUndefined()
    expect(listPlugins(home)).toEqual([])
    expect(fs.existsSync(path.join(home, '.ode'))).toBe(false)

    const steps: InstallProgress[] = []
    const r = await installPlugin({ home, source: src, onProgress: (p) => steps.push(p) })
    expect(steps.map((s) => s.step)).toEqual(['fetch', 'read', 'copy', 'verify', 'save'])
    expect(steps[3]!.message).toMatch(/^3 files/)
    expect(r.replaced).toBe(false)
    expect((await previewPlugin({ home, source: src })).installed).toMatchObject({ version: '1.0.0', digest: r.digest })
  })

  it('pins git sources with fetch + checkout steps and reports the replaced version on update', async () => {
    const src = plugin(path.join(tmp, 'repo'))
    git(src, 'init', '-q', '-b', 'main')
    git(src, 'add', '-A')
    git(src, 'commit', '-qm', 'one')
    const first = git(src, 'rev-parse', 'HEAD')
    const steps: string[] = []
    const r = await installPlugin({ home, source: `file://${src}#main`, onProgress: (p) => steps.push(p.step) })
    expect(steps).toEqual(['fetch', 'checkout', 'read', 'copy', 'verify', 'save'])
    expect(r.commit).toBe(first)
    plugin(src, '1.1.0')
    write(path.join(src, 'skills', 'pricing', 'SKILL.md'), '---\nname: pricing\ndescription: Margins\n---\nbody\n')
    git(src, 'add', '-A')
    git(src, 'commit', '-qm', 'two')
    const pv = await previewPlugin({ home, source: `file://${src}`, ref: 'main' })
    expect(pv.installed?.version).toBe('1.0.0')
    expect(pv.version).toBe('1.1.0')
    const up: string[] = []
    const u = await updatePlugin('shop-tools', { home, onProgress: (p) => up.push(`${p.step}:${p.message}`) })
    expect(u).toMatchObject({ replaced: true, version: '1.1.0', previousVersion: '1.0.0', previousCommit: first })
    expect(up.at(-1)).toBe('save:Replacing shop-tools v1.0.0')
    expect(listPlugins(home)[0]!.contents!.skills.map((s) => s.name).sort()).toEqual(['shop-tools:pricing', 'shop-tools:restock'])
  })

  it('a failed install stops at its step and changes nothing', async () => {
    const steps: string[] = []
    await expect(installPlugin({ home, source: path.join(tmp, 'nope'), onProgress: (p) => steps.push(p.step) })).rejects.toThrow(/No plugin folder/)
    expect(steps).toEqual(['fetch'])
    const src = plugin(path.join(tmp, 'src'))
    const s2: string[] = []
    await expect(installPlugin({ home, source: src, digest: 'sha256:00', onProgress: (p) => s2.push(p.step) })).rejects.toThrow(/Digest mismatch/)
    expect(s2.at(-1)).toBe('verify')
    expect(listPlugins(home)).toEqual([])
  })

  it('parses sources and lists manifest hooks', () => {
    expect(parsePluginSource('https://x.test/p.git#v1')).toEqual({ git: true, src: 'https://x.test/p.git', ref: 'v1' })
    expect(parsePluginSource('rel', undefined, '/base')).toEqual({ git: false, src: '/base/rel' })
    expect(() => parsePluginSource('  ')).toThrow(/folder or a git URL/)
    expect(() => parsePluginSource('https://x.test/p.git#--upload-pack=x')).toThrow(/Invalid ref/)
    const dir = path.join(tmp, 'm')
    fs.mkdirSync(dir)
    expect(pluginHookCommands(dir, { name: 'm', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check.sh' }] }] } })).toEqual([{ event: 'PreToolUse', matcher: 'Bash', command: 'check.sh' }])
    expect(pluginHookCommands(dir)).toEqual([])
  })
})
