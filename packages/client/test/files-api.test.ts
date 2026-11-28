import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listWorkspaceFiles } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-proj-'))
  const w = (f: string, t = 'x') => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t))
  w('.gitignore', 'dist/\n*.log\n')
  w('src/components/Composer.tsx')
  w('src/index.ts')
  w('README.md')
  w('.ode/settings.json', '{}')
  w('dist/bundle.js')
  w('debug.log')
  w('.git/HEAD', 'ref: refs/heads/main\n')
  return dir
}

describe('workspace files for @ mentions', () => {
  it('lists files and folders, respects .gitignore without a git repo, skips .git, includes dotfiles', async () => {
    const dir = project()
    const r = await listWorkspaceFiles(dir)
    expect(r.files).toEqual(['.gitignore', '.ode/settings.json', 'README.md', 'src/components/Composer.tsx', 'src/index.ts'])
    expect(r.dirs).toEqual(['.ode/', 'src/', 'src/components/'])
    expect(r.truncated).toBe(false)
    const capped = await listWorkspaceFiles(dir, { limit: 2 })
    expect(capped.files).toHaveLength(2)
    expect(capped.truncated).toBe(true)
  })

  it('serves GET /api/files and validates cwd', async () => {
    const dir = project()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'files-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.files(dir)
    expect(r.cwd).toBe(path.resolve(dir))
    expect(r.files).toContain('src/components/Composer.tsx')
    expect(r.files).not.toContain('dist/bundle.js')
    expect(r.dirs).toContain('src/components/')
    await expect(c.files('relative/path')).rejects.toBeInstanceOf(ApiError)
    await expect(c.files(path.join(dir, 'nope'))).rejects.toMatchObject({ status: 400 })
    // unauthenticated requests are refused
    const res = await fetch(`${s.url}/api/files?cwd=${encodeURIComponent(dir)}`)
    expect(res.status).toBe(401)
  })
})
