import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyPatchTool,
  bashTool,
  createAgentShell,
  createSession,
  editTool,
  forkSession,
  grepTool,
  hookEnv,
  LspPool,
  mcpToolName,
  MemorySessionStore,
  moveFileTool,
  readTool,
  resolveEditMatch,
  resolveSessionMaxSteps,
  runSplit,
  saveMcpImages,
  ScriptedMockModel,
  SqliteSessionStore,
  truncateWithSpill,
  writeSettingsJson,
  writeTool,
  type AgentEvent,
  type LspServerSpec,
} from '../src'
import { stripAnsi } from '../src/tools/bash'
import { resolvePath } from '../src/tools/util'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(d)
  return d
}

describe('P3 core & engine bug fixes + OpenCode parity upgrades', () => {
  it('hydrates ctx.readFiles across session rebuilds, normalizes symlink aliases, and catches external mtime edits', async () => {
    const root = tmp('p3-readfiles-')
    const realWs = path.join(root, 'real-ws')
    const linkWs = path.join(root, 'link-ws')
    fs.mkdirSync(realWs, { recursive: true })
    fs.symlinkSync(realWs, linkWs)
    const file = path.join(realWs, 'app.ts')
    fs.writeFileSync(file, 'export const a = 1\n')

    // Symlink alias normalization in resolvePath
    expect(resolvePath(realWs, path.join(linkWs, 'app.ts'))).toBe(file)

    const store = new MemorySessionStore()
    const s1 = createSession({
      model: new ScriptedMockModel([
        { toolCalls: [{ name: 'Read', input: { file_path: 'app.ts' } }] },
        { text: 'read done' },
      ]),
      cwd: realWs,
      home: root,
      skillDirs: [],
      mode: 'auto',
      store,
      sessionId: 'chat-1',
    })
    for await (const _ of s1.send('read app.ts')) {
      // drain
    }

    // Recreate session (simulating model/thinking/mode change on PATCH /api/sessions/:id)
    const s2 = createSession({
      model: new ScriptedMockModel({
        turns: [
          [],
          [
            { toolCalls: [{ name: 'Edit', input: { file_path: 'app.ts', old_string: 'const a = 1', new_string: 'const a = 2' } }] },
            { text: 'edit done' },
          ],
        ],
      }),
      cwd: realWs,
      home: root,
      skillDirs: [],
      mode: 'auto',
      store,
      sessionId: 'chat-1',
    })
    const events: AgentEvent[] = []
    for await (const e of s2.send('now edit app.ts')) events.push(e)
    const res = events.find((e) => e.type === 'tool.result' && e.name === 'Edit') as Extract<AgentEvent, { type: 'tool.result' }>
    expect(res.isError).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe('export const a = 2\n')

    // External modification after Read/Edit is caught before overwriting
    const future = (Date.now() + 5_000) / 1000
    fs.writeFileSync(file, 'export const a = 999 // edited in IDE\n')
    fs.utimesSync(file, future, future)

    const s3Events: AgentEvent[] = []
    const s2b = createSession({
      model: new ScriptedMockModel([
        { toolCalls: [{ name: 'Read', input: { file_path: 'app.ts' } }] },
        { text: 'ok' },
      ]),
      cwd: realWs,
      home: root,
      skillDirs: [],
      mode: 'fullAccess',
      store,
      sessionId: 'chat-mtime',
    })
    for await (const _ of s2b.send('read')) {
      // record initial mtime in s2b
    }
    const later = (Date.now() + 10_000) / 1000
    fs.writeFileSync(file, 'export const a = 777\n')
    fs.utimesSync(file, later, later)

    // Reuse s2b's internal readFiles by running a second turn on s2b
    // (ScriptedMockModel needs a multi-turn script, so test via TrackedReadFiles directly too)
    const ctx = { cwd: realWs, readFiles: (await import('../src')).createSessionReadFiles(store, 'chat-1', realWs) }
    await readTool.execute({ file_path: 'app.ts' }, ctx)
    const bump = (Date.now() + 20_000) / 1000
    fs.writeFileSync(file, 'export const a = 888\n')
    fs.utimesSync(file, bump, bump)
    const blockedEdit = await editTool.execute({ file_path: 'app.ts', old_string: 'const a = 888', new_string: 'const a = 0' }, ctx)
    expect(blockedEdit.isError).toBe(true)
    expect(blockedEdit.output).toContain('modified since it was last read')
    const blockedWrite = await writeTool.execute({ file_path: 'app.ts', content: 'clobber\n' }, ctx)
    expect(blockedWrite.isError).toBe(true)
    expect(blockedWrite.output).toContain('modified since it was last read')
    void s3Events
  })


  it('LspPool deduplicates concurrent in-flight startups so only one server process is spawned', async () => {
    const dir = tmp('p3-lsp-pool-')
    const countFile = path.join(dir, 'spawns.txt')
    const srvScript = path.join(dir, 'fake-lsp.mjs')
    fs.writeFileSync(
      srvScript,
      `import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(countFile)}, '1\\n')
let buf = Buffer.alloc(0)
function send(msg) {
  const b = Buffer.from(JSON.stringify(msg), 'utf8')
  process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n')
  process.stdout.write(b)
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    const idx = buf.indexOf('\\r\\n\\r\\n')
    if (idx < 0) break
    const m = /Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, idx).toString('ascii'))
    const len = Number(m?.[1] ?? 0)
    if (buf.length < idx + 4 + len) break
    const msg = JSON.parse(buf.slice(idx + 4, idx + 4 + len).toString('utf8'))
    buf = buf.slice(idx + 4 + len)
    if (msg.method === 'initialize') setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } }), 80)
    else if (msg.method === 'shutdown') send({ jsonrpc: '2.0', id: msg.id, result: null })
    else if (msg.method === 'exit') process.exit(0)
  }
})
`,
    )
    const spec: LspServerSpec = {
      id: 'fake',
      name: 'fake-lsp',
      extensions: ['.ts'],
      commands: [{ command: process.execPath, args: [srvScript] }],
      install: 'none',
    }
    const pool = new LspPool({ specs: [spec] })
    try {
      const [h1, h2, h3] = await Promise.all([
        pool.forFile(path.join(dir, 'a.ts'), dir),
        pool.forFile(path.join(dir, 'b.ts'), dir),
        pool.forFile(path.join(dir, 'c.ts'), dir),
      ])
      expect('client' in h1 && 'client' in h2 && 'client' in h3).toBe(true)
      if ('client' in h1 && 'client' in h2) expect(h1.client).toBe(h2.client)
      expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(1)
    } finally {
      await pool.dispose()
    }
  })

  it('SqliteSessionStore invalidates its in-memory cache when another process writes via WAL', () => {
    const dir = tmp('p3-sqlite-wal-')
    const dbFile = path.join(dir, 'sessions.db')
    const desktop = new SqliteSessionStore(dbFile)
    const cli = new SqliteSessionStore(dbFile)
    try {
      desktop.create({ id: 's1', cwd: dir, model: 'mock/a', createdAt: '2026-11-17T00:00:00Z' })
      desktop.append('s1', { role: 'user', content: 'from desktop' })
      expect(desktop.get('s1')!.messages).toHaveLength(1)

      // CLI appends a turn to the same session in its own connection
      cli.append('s1', { role: 'assistant', content: 'from cli' })
      cli.updateMeta('s1', { title: 'Updated by CLI' })

      // Desktop immediately sees the fresh messages & meta instead of stale cache
      const refreshed = desktop.get('s1')!
      expect(refreshed.messages).toHaveLength(2)
      expect(refreshed.meta.title).toBe('Updated by CLI')
    } finally {
      desktop.db.close()
      cli.db.close()
    }
  })

  it('hardens settings.json 0o600 mode, hookEnv secret stripping, forkSession shell/rules, split git identity, and the no-cap step default', async () => {
    const dir = tmp('p3-misc-')
    const settingsPath = path.join(dir, 'settings.json')
    writeSettingsJson(settingsPath, { model: 'gpt-6' })
    if (process.platform !== 'win32') {
      expect(fs.statSync(settingsPath).mode & 0o777).toBe(0o600)
    }

    const env = hookEnv(dir, {
      PATH: '/usr/bin',
      ODE_AGENT_TOKEN: 'secret-daemon-token',
      GITHUB_TOKEN: 'ghp_xxx',
      AWS_SECRET_ACCESS_KEY: 'aws_xxx',
      SLACK_BOT_TOKEN: 'xoxb-xxx',
      DATABASE_URL: 'postgres://u:p@h/db',
      CUSTOM_PRIVATE_KEY: 'pem',
      NORMAL_VAR: 'keep-me',
    })
    expect(env.ODE_AGENT_TOKEN).toBeUndefined()
    expect(env.GITHUB_TOKEN).toBeUndefined()
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(env.SLACK_BOT_TOKEN).toBeUndefined()
    expect(env.DATABASE_URL).toBeUndefined()
    expect(env.CUSTOM_PRIVATE_KEY).toBeUndefined()
    expect(env.NORMAL_VAR).toBe('keep-me')

    // forkSession preserves shell & sessionRules
    const store = new MemorySessionStore()
    store.create({ id: 'orig', cwd: dir, model: 'mock/m', createdAt: '2026-11-17T00:00:00Z', sessionRules: ['Bash(npm test*)'] })
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
    const sh = createAgentShell({ store, id: 'orig', root: dir })
    sh.run('cd sub && export PORT=4000')
    store.append('orig', { role: 'user', content: 'hi' }, { role: 'assistant', content: 'there' })
    const forked = forkSession({ store, sessionId: 'orig' })
    expect(forked.meta.shell?.cwd).toBe('sub')
    expect(forked.meta.shell?.env.PORT?.value).toBe('4000')
    expect(forked.meta.sessionRules).toEqual(['Bash(npm test*)'])

    expect(resolveSessionMaxSteps({ maxSteps: 0 })).toBe(Number.POSITIVE_INFINITY)

    // runSplit succeeds even when repo has no git user.name / user.email configured
    const repoDir = path.join(dir, 'repo')
    fs.mkdirSync(repoDir)
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir })
    execFileSync('git', ['-c', 'user.name=Init', '-c', 'user.email=i@x', 'commit', '--allow-empty', '-qm', 'init'], { cwd: repoDir })
    const noGitIdentityEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', HOME: dir }
    const prevHome = process.env.HOME
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL
    process.env.HOME = noGitIdentityEnv.HOME
    process.env.GIT_CONFIG_GLOBAL = '/dev/null'
    try {
      const gen = runSplit(
        'call-split',
        { concurrency: 1, tasks: [{ description: 'add f', prompt: 'write f', subagent_type: 'general-purpose' }] },
        repoDir,
        undefined,
        async function* (_id, _task, wt) {
          fs.writeFileSync(path.join(wt.path, 'f.txt'), 'split content\n')
          return { output: 'done\nTests: passed', isError: false }
        },
      )
      let res: IteratorResult<AgentEvent, { output: string; isError: boolean }>
      do {
        res = await gen.next()
      } while (!res.done)
      expect(res.value.isError).toBe(false)
    } finally {
      process.env.HOME = prevHome
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal
    }
  })

  it('handles UTF-8 chunk splits, progress CR/OSC stripping, spill-to-disk, Grep prefix safety, MoveFile symlinks, and mcpToolName hashes', async () => {
    const dir = tmp('p3-tools-')

    // stripAnsi strips OSC hyperlinks and collapses \r progress overwrites while preserving \n
    expect(stripAnsi('\x1b]8;;https://example.com\x07link\x1b]8;;\x07\n10%\r50%\r100%\ndone\r\nnext')).toBe('link\n100%\ndone\nnext')

    // Bash UTF-8 multi-byte safety + spill-to-disk
    const ctx = { cwd: dir, readFiles: new Set<string>() }
    const utf8Res = await bashTool.execute({ command: `node -e 'const b = Buffer.from("你好世界🚀\\n"); process.stdout.write(b.subarray(0, 4)); setTimeout(() => process.stdout.write(b.subarray(4)), 10)'` }, ctx)
    expect(utf8Res.isError).toBe(false)
    expect(utf8Res.output).toBe('你好世界🚀')

    const spilled = truncateWithSpill('x'.repeat(35_000), 1_000, 'test', path.join(dir, 'spills'))
    expect(spilled).toContain('characters truncated')
    expect(spilled).toContain('Full output (35000 chars) saved to')

    // Grep does not strip workspace path from inside matched file contents
    fs.writeFileSync(path.join(dir, 'cfg.txt'), `root=${dir}/sub/file.json\n`)
    const g = await grepTool.execute({ pattern: 'root=', output_mode: 'content' }, ctx)
    expect(g.output).toBe(`cfg.txt:1:root=${dir}/sub/file.json`)

    // MoveFile preserves symlinks inside moved folders
    const pkgOld = path.join(dir, 'old-pkg')
    fs.mkdirSync(pkgOld)
    fs.writeFileSync(path.join(pkgOld, 'real.txt'), 'hello\n')
    fs.symlinkSync('real.txt', path.join(pkgOld, 'alias.txt'))
    const mv = await moveFileTool.execute({ from: 'old-pkg', to: 'new-pkg', update_imports: false }, ctx)
    expect(mv.isError).toBeFalsy()
    expect(fs.existsSync(pkgOld)).toBe(false)
    expect(fs.lstatSync(path.join(dir, 'new-pkg', 'alias.txt')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'new-pkg', 'alias.txt'), 'utf8')).toBe('hello\n')

    // mcpToolName avoids collisions past 64 chars
    const n1 = mcpToolName('enterprise_workspace_atlassian_integration', 'jira_issue_get_all_comments_paginated')
    const n2 = mcpToolName('enterprise_workspace_atlassian_integration', 'jira_issue_get_all_attachments_paginated')
    expect(n1).toHaveLength(64)
    expect(n2).toHaveLength(64)
    expect(n1).not.toBe(n2)

    // saveMcpImages prunes excess temp images
    const imgDir = path.join(dir, 'mcp-imgs')
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    for (let i = 0; i < 85; i++) saveMcpImages({ content: [{ type: 'image', mimeType: 'image/png', data: png1x1 }] }, 'srv', imgDir)
    expect(fs.readdirSync(imgDir).length).toBeLessThanOrEqual(80)

  })

  it('supports fuzzy Edit fallbacks (indentation, trailing whitespace, block anchor) and ApplyPatch (V4A + unified diff)', async () => {
    const dir = tmp('p3-edit-patch-')
    const f = path.join(dir, 'math.ts')
    fs.writeFileSync(
      f,
      [
        'export function computeTotal(items: number[]) {',
        '    let sum = 0   ',
        '    for (const x of items) {',
        '        sum += x',
        '    }',
        '    return sum',
        '}',
        '',
      ].join('\n'),
    )
    const ctx = { cwd: dir, readFiles: new Set<string>() }
    await readTool.execute({ file_path: 'math.ts' }, ctx)

    // Indentation + trailing whitespace mismatch in old_string succeeds unambiguously and preserves 4-space indent
    const e1 = await editTool.execute(
      {
        file_path: 'math.ts',
        old_string: '  let sum = 0\n  for (const x of items) {\n    sum += x\n  }',
        new_string: '  const sum = items.reduce((a, b) => a + b, 0)',
      },
      ctx,
    )
    expect(e1.isError).toBeFalsy()
    expect(fs.readFileSync(f, 'utf8')).toContain('    const sum = items.reduce((a, b) => a + b, 0)\n    return sum')

    // Block-anchor fallback matches >=3-line block with minor interior drift
    const anchored = resolveEditMatch(
      'function demo() {\n  const alpha = computeAlpha(1, 2)\n  return alpha\n}\n',
      'function demo() {\n  const alpha = computeAlpha(1,2)\n  return alpha\n}',
      'function demo() {\n  return 42\n}',
      'function demo() {\n  const alpha = computeAlpha(1,2)\n  return alpha\n}',
      'function demo() {\n  return 42\n}',
    )
    expect(anchored.count).toBe(1)

    // ApplyPatch V4A Add + Update + Delete
    const v4a = [
      '*** Begin Patch',
      '*** Add File: src/hello.ts',
      '+export const greeting = "hello"',
      '+export const target = "world"',
      '*** Update File: math.ts',
      '@@',
      ' export function computeTotal(items: number[]) {',
      '-    const sum = items.reduce((a, b) => a + b, 0)',
      '+    const sum = items.reduce((acc, n) => acc + n, 0)',
      '     return sum',
      '*** End Patch',
    ].join('\n')
    const p1 = await applyPatchTool.execute({ patch: v4a }, ctx)
    expect(p1.isError).toBeFalsy()
    expect(fs.readFileSync(path.join(dir, 'src/hello.ts'), 'utf8')).toBe('export const greeting = "hello"\nexport const target = "world"\n')
    expect(fs.readFileSync(f, 'utf8')).toContain('items.reduce((acc, n) => acc + n, 0)')

    // ApplyPatch Unified Diff
    const unified = [
      '--- a/src/hello.ts',
      '+++ b/src/hello.ts',
      '@@ -1,2 +1,2 @@',
      '-export const greeting = "hello"',
      '+export const greeting = "hi"',
      ' export const target = "world"',
    ].join('\n')
    const p2 = await applyPatchTool.execute({ patch: unified }, ctx)
    expect(p2.isError).toBeFalsy()
    expect(fs.readFileSync(path.join(dir, 'src/hello.ts'), 'utf8')).toContain('greeting = "hi"')

    // GPT-5 / GPT-6 / Codex sessions automatically offer ApplyPatch
    const gpt6Session = createSession({ model: new ScriptedMockModel([]), modelId: 'openai/gpt-6', cwd: dir, home: dir, skillDirs: [] })
    expect(gpt6Session.tools.get('ApplyPatch')).toBeDefined()
  })
})
