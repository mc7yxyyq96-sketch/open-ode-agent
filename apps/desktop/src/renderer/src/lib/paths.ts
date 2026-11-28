/**
 * BL-211: path helpers for display in the renderer that work for POSIX paths and Windows paths
 * (`C:\Users\me\app`, `C:/Users/me/app`, `\\server\share\app`). The renderer has no `node:path`, and the
 * server sends paths in the machine's own form, so on Windows they use backslashes and the drive letter's case
 * can differ between sources ("c:\" from a picker vs "C:\" from the OS).
 */

const SEP = /[\\/]/

/** `C:\…`, `C:/…`, `C:` or a UNC path `\\server\share` */
export const isWindowsPath = (p: string) => /^[a-zA-Z]:(?:[\\/]|$)/.test(p) || /^\\\\[^\\]/.test(p)

/** the separator a path uses (Windows paths with no "/" use "\") */
export const pathSep = (p: string): '/' | '\\' => (p.includes('\\') && !p.includes('/') ? '\\' : '/')

/** drop trailing separators, but keep a root ("/", "C:\") as it is */
export function trimSep(p: string): string {
  if (p === '/' || /^[a-zA-Z]:[\\/]$/.test(p)) return p
  const t = p.replace(/[\\/]+$/, '')
  return t || p
}

/** last path segment ("app" for "C:\Users\me\app\", "~" stays "~"); the input when it has none */
export function baseName(p: string): string {
  return p.split(SEP).filter(Boolean).pop() ?? p
}

/** "src/" + "a.ts" for "src/a.ts", "C:\x\" + "a.ts" for "C:\x\a.ts"; the dir keeps its trailing separator */
export function splitDirBase(p: string): { dir: string; base: string } {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i < 0 ? { dir: '', base: p } : { dir: p.slice(0, i + 1), base: p.slice(i + 1) }
}

/** comparable form: Windows paths ignore case and treat "\" and "/" the same */
const norm = (p: string, win: boolean) => (win ? p.replace(/\\/g, '/').toLowerCase() : p)

/**
 * Where `p` is inside `root`: "" when it is the root itself, the rest ("src\a.ts", without the leading separator)
 * when it is under it, undefined when it is elsewhere. "/a/bc" is not inside "/a/b".
 */
export function pathWithin(p: string, root: string): string | undefined {
  if (!p || !root) return undefined
  const win = isWindowsPath(root) || isWindowsPath(p)
  const r = norm(trimSep(root), win)
  const q = norm(p, win)
  if (q === r || norm(trimSep(p), win) === r) return ''
  const withSep = r.endsWith('/') ? r : r + '/'
  if (!q.startsWith(withSep)) return undefined
  return p.slice(withSep.length)
}

/** the same folder (trailing separators ignored; case and separator ignored for Windows paths) */
export const samePath = (a?: string, b?: string) => !!a && !!b && pathWithin(a, b) === ''
