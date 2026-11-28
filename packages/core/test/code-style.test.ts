// BL-340a: code-style gate: `pnpm lint` (biome) has no errors, and the core's big files cannot silently grow back
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../..')

describe('code style gate', () => {
  it('pnpm lint reports no errors', () => {
    const bin = path.join(root, 'node_modules/.bin/biome')
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const dirs = String(pkg.scripts.lint).replace(/^biome lint /, '').split(' ')
    const r = spawnSync(bin, ['lint', ...dirs, '--max-diagnostics=20'], { cwd: root, encoding: 'utf8' })
    expect(r.status, (r.stdout + r.stderr).slice(0, 3000)).toBe(0)
  })

  it('core source files stay under their size cap (split files instead of raising a cap)', () => {
    const caps: Record<string, number> = { 'loop.ts': 540, 'engine/tool-runner.ts': 380, 'engine/model-step.ts': 190, 'engine/step-tools.ts': 160, 'engine/turn-start.ts': 100, 'engine/turn-end.ts': 70 }
    const DEFAULT_CAP = 1000
    // files that were already over the default cap on 2026-11-05 may not grow; they are split in later BL-34x items
    const legacy: Record<string, number> = {
      'codeintel/calls.ts': 840,
      'plugins/index.ts': 785,
    }
    const over: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.ts')) {
          const rel = path.relative(path.join(root, 'packages/core/src'), p)
          const lines = fs.readFileSync(p, 'utf8').split('\n').length
          const cap = caps[rel] ?? legacy[rel] ?? DEFAULT_CAP
          if (lines > cap) over.push(`${rel}: ${lines} > ${cap}`)
        }
      }
    }
    walk(path.join(root, 'packages/core/src'))
    expect(over).toEqual([])
  })


})
