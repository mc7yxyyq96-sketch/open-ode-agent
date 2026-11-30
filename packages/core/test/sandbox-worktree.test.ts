import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sandboxedCommand } from '../src'

describe('sandbox in a git worktree', () => {
  it('does not try to cover .git/hooks when .git is a file (worktree), so bubblewrap can start', () => {
    const wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-sbx-wt-')))
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /nonexistent/.git/worktrees/x\n')
    const r = sandboxedCommand('true', { mode: 'workspace-write', network: false, writableRoots: [] }, { cwd: wt, support: { available: true, backend: 'bubblewrap', path: '/usr/bin/bwrap' } as any })
    const joined = r.args.join(' ')
    expect(joined).not.toContain(`${wt}/.git/hooks`)
    expect(r.args).toContain('--unshare-net')
  })
})
