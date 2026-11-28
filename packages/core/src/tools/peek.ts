import fs from 'node:fs'
import path from 'node:path'
import { PermissionEngine, isSecretFile, type PermissionRules } from '../permission/engine'

/** BL-106: why a file can't be shown in the desktop code peek */
export type PeekRefusal = 'outside' | 'secret' | 'denied' | 'missing' | 'not-a-file' | 'binary'

export type PeekResult =
  | {
      ok: true
      /** absolute path (symlinks resolved) */
      path: string
      /** workspace-relative, `/`-separated */
      rel: string
      text: string
      /** lines in `text` */
      lines: number
      /** bytes on disk */
      size: number
      mtimeMs: number
      /** only the first `maxBytes` were read (cut at a line end) */
      truncated: boolean
    }
  | { ok: false; code: PeekRefusal; rel: string; message: string }

export const PEEK_LIMITS = { maxBytes: 1024 * 1024 }

const inside = (root: string, p: string) => {
  const r = path.relative(root, p)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

/** BL-106c: size + mtime of a peekable file (same guards as `peekFile`, nothing is read) so a viewer can poll for outside edits */
export type PeekStat = { ok: true; rel: string; size: number; mtimeMs: number } | { ok: false; code: PeekRefusal; rel: string; message: string }

export function peekStat(cwd: string, file: string, o: { rules?: PermissionRules } = {}): PeekStat {
  const g = guard(cwd, file, o.rules)
  if (!g.ok) return g
  return { ok: true, rel: g.rel, size: g.st.size, mtimeMs: g.st.mtimeMs }
}

/** FE-a: the same guard for the editable panel (tools/file-edit.ts) */
export type PeekGuarded = Guarded
type Guarded = { ok: true; real: string; rel: string; st: fs.Stats } | { ok: false; code: PeekRefusal; rel: string; message: string }

export function peekGuard(cwd: string, file: string, rules?: PermissionRules): Guarded {
  return guard(cwd, file, rules)
}

function guard(cwd: string, file: string, rules?: PermissionRules): Guarded {
  const root = path.resolve(cwd)
  let realRoot = root
  try {
    realRoot = fs.realpathSync(root)
  } catch (e: any) {
    if (e?.code !== 'ENOENT' && e?.code !== 'EACCES') realRoot = root
  }
  const abs = path.resolve(root, file)
  const relOf = (p: string, base: string) => path.relative(base, p).split(path.sep).join('/')
  const rel = inside(root, abs) ? relOf(abs, root) : file
  const no = (code: PeekRefusal, message: string): Guarded => ({ ok: false, code, rel, message })
  if (!inside(root, abs)) return no('outside', 'This file is outside the workspace.')
  if (isSecretFile(abs)) return no('secret', 'Looks like a secret file (keys, tokens, .env), so it is not shown.')
  const engine = new PermissionEngine({ rules, cwd: root })
  if (engine.denyReason({ tool: 'Read', kind: 'read', paths: [abs] })) return no('denied', 'A Read deny rule in your settings covers this file.')
  let real: string
  try {
    real = fs.realpathSync(abs)
  } catch {
    return no('missing', 'File not found. It may have been moved or deleted.')
  }
  if (!inside(realRoot, real)) return no('outside', 'This path links to a file outside the workspace.')
  if (isSecretFile(real)) return no('secret', 'Looks like a secret file (keys, tokens, .env), so it is not shown.')
  if (engine.denyReason({ tool: 'Read', kind: 'read', paths: [path.join(root, relOf(real, realRoot))] })) return no('denied', 'A Read deny rule in your settings covers this file.')
  let st: fs.Stats
  try {
    st = fs.statSync(real)
  } catch {
    return no('missing', 'File not found. It may have been moved or deleted.')
  }
  if (!st.isFile()) return no('not-a-file', 'This is a folder, not a file.')
  return { ok: true, real, rel: relOf(abs, root), st }
}

/**
 * Read a workspace file for a read-only viewer: the same limits a Read call has (the workspace,
 * secret-file names, Read deny rules from settings), and nothing outside the workspace even through symlinks.
 */
export function peekFile(cwd: string, file: string, o: { rules?: PermissionRules; maxBytes?: number } = {}): PeekResult {
  const g = guard(cwd, file, o.rules)
  if (!g.ok) return g
  const { real, st } = g
  const no = (code: PeekRefusal, message: string): PeekResult => ({ ok: false, code, rel: g.rel, message })
  const max = o.maxBytes ?? PEEK_LIMITS.maxBytes
  const fd = fs.openSync(real, 'r')
  let buf: Buffer
  try {
    buf = Buffer.alloc(Math.min(st.size, max))
    let off = 0
    while (off < buf.length) {
      const n = fs.readSync(fd, buf, off, buf.length - off, off)
      if (!n) break
      off += n
    }
    buf = buf.subarray(0, off)
  } finally {
    fs.closeSync(fd)
  }
  if (buf.subarray(0, 8192).includes(0)) return no('binary', 'Binary file, nothing to show as text.')
  const truncated = st.size > buf.length
  let text = buf.toString('utf8')
  if (truncated) {
    const nl = text.lastIndexOf('\n')
    if (nl > 0) text = text.slice(0, nl)
  }
  text = text.replace(/\r\n/g, '\n')
  if (text.endsWith('\n')) text = text.slice(0, -1)
  return { ok: true, path: real, rel: g.rel, text, lines: text ? text.split('\n').length : 0, size: st.size, mtimeMs: st.mtimeMs, truncated }
}
