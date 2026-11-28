import fs from 'node:fs'
import path from 'node:path'
import type { McpServerConfig } from '../mcp/config'

/** Resolve an existing or planned path through realpath of its deepest existing ancestor. */
function realOrPlanned(p: string): string | undefined {
  const abs = path.resolve(p)
  try {
    return fs.realpathSync(abs)
  } catch (e: any) {
    if (e?.code !== 'ENOENT') return undefined
  }
  const tail: string[] = []
  let cur = abs
  for (;;) {
    const parent = path.dirname(cur)
    if (parent === cur) return abs
    tail.unshift(path.basename(cur))
    cur = parent
    try {
      return path.join(fs.realpathSync(cur), ...tail)
    } catch (e: any) {
      if (e?.code !== 'ENOENT') return undefined
    }
  }
}

export function isWithinRealRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep)
}

/** Reject any symlink inside `root` (skipping `.git`) whose resolved target escapes `realpathSync(root)`. */
export function assertNoEscapingSymlinks(root: string, makeError: (msg: string) => Error): void {
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
  } catch {
    return
  }
  const walk = (dir: string, relBase: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === '.git') continue
      const abs = path.join(dir, e.name)
      const rel = relBase ? `${relBase}/${e.name}` : e.name
      if (e.isSymbolicLink()) {
        let target: string | undefined
        try {
          target = fs.realpathSync(abs)
        } catch {
          try {
            const rawLink = fs.readlinkSync(abs)
            const linkAbs = path.isAbsolute(rawLink) ? rawLink : path.resolve(fs.realpathSync(dir), rawLink)
            target = realOrPlanned(linkAbs)
          } catch {
            target = undefined
          }
        }
        if (!target || !isWithinRealRoot(realRoot, target)) {
          throw makeError(`Plugin symlink "${rel}" resolves outside the plugin root`)
        }
      } else if (e.isDirectory()) {
        walk(abs, rel)
      }
    }
  }
  walk(realRoot, '')
}

/** `${CLAUDE_PLUGIN_ROOT}` / `${PLUGIN_ROOT}` → the plugin folder (other `${VAR}`s are left for MCP env expansion). */
export function withPluginRoot(c: McpServerConfig, root: string): McpServerConfig {
  const f = (s: string) => s.replace(/\$\{(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT)\}/g, root)
  const map = (o?: Record<string, string>) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(String(v))])) : undefined)
  return {
    ...c,
    ...(c.command ? { command: f(c.command) } : {}),
    ...(c.args ? { args: c.args.map((a) => f(String(a))) } : {}),
    ...(c.env ? { env: map(c.env) } : {}),
    ...(c.cwd ? { cwd: f(c.cwd) } : {}),
    ...(c.url ? { url: f(c.url) } : {}),
  }
}
