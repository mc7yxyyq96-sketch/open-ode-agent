// The desktop page cannot load Node-only modules: a value import from `@ode/core` itself pulls the whole package
// (ripgrep, tree-sitter, fs …) into the renderer bundle and the page fails to start ("createRequire is not a function",
// seen after the 博爱 prompt-limit change). Renderer files take values only from Node-free subpaths
// (`@ode/core/boai-prompt`, `@ode/core/redact`, …); `import type` from the root is fine.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../src/renderer/src')
const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(d, e.name)] : []))

describe('renderer imports from @ode/core', () => {
  it('takes values only from subpaths, never from the package root', () => {
    const bad: string[] = []
    for (const f of files(root)) {
      const src = fs.readFileSync(f, 'utf8')
      for (const m of src.matchAll(/^\s*(import|export)\s+(?!type\b)([^;'"]*?)\s+from\s+'@agent\/core'/gm)) bad.push(`${path.relative(root, f)}: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`)
    }
    expect(bad).toEqual([])
  })
})
