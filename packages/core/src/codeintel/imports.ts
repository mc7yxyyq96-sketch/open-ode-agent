/**
 * BL-070: import specifiers per language and their resolution to files of the same repo.
 * Only edges inside the repo matter for ranking, so packages from registries simply don't resolve.
 */
import path from 'node:path/posix'
import type { CodeLang } from './lang'

/** import specifiers as written (`./util`, `pkg.mod`, `crate::a::b`, `"x.h"` …) */
export function extractImports(src: string, masked: string, lang: CodeLang): string[] {
  const out: string[] = []
  // a match counts only if its first character is code (not inside a comment or string)
  const scan = (re: RegExp, group = 1) => {
    re.lastIndex = 0
    for (let m; (m = re.exec(src)); ) {
      const at = m.index + Math.max(0, m[0].search(/[A-Za-z#]/))
      if (masked[at] !== src[at]) continue
      const v = m[group]
      if (v) out.push(v)
    }
  }
  switch (lang) {
    case 'ts':
    case 'js':
      scan(/(?:^|[\s;}])(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?['"]([^'"\n]+)['"]/g)
      scan(/\b(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g)
      break
    case 'py':
      for (const m of src.matchAll(/^[ \t]*from\s+(\.*[\w.]*)\s+import\s+([^\n#]+)/gm)) {
        if (masked[m.index! + m[0].indexOf('from')] !== 'f') continue
        const base = m[1]!
        // `from . import a, b` / `from pkg import mod` → also try each imported name as a module
        const names = m[2]!.replace(/[()\\]/g, ' ').split(',').map((s) => s.trim().split(/\s+/)[0]!).filter((n) => /^\w+$/.test(n))
        out.push(base)
        for (const n of names) out.push(base.endsWith('.') ? base + n : `${base}.${n}`)
      }
      for (const m of src.matchAll(/^[ \t]*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/gm)) {
        if (masked[m.index! + m[0].indexOf('import')] !== 'i') continue
        for (const part of m[1]!.split(',')) out.push(part.trim().split(/\s+/)[0]!)
      }
      break
    case 'go':
      for (const m of src.matchAll(/^import\s*\(([\s\S]*?)^\)/gm)) for (const q of m[1]!.matchAll(/"([^"\n]+)"/g)) out.push(q[1]!)
      scan(/^import\s+(?:[\w.]+\s+)?"([^"\n]+)"/gm)
      break
    case 'rust':
      scan(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm)
      for (const m of src.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gm)) {
        if (masked[m.index! + m[0].indexOf('use')] !== 'u') continue
        const spec = m[1]!.replace(/\s+/g, '')
        // `use crate::a::{b, c::D}` → crate::a::b, crate::a::c::D
        const brace = /^(.*?)::\{(.*)\}$/.exec(spec)
        if (brace) for (const part of splitTop(brace[2]!)) out.push(`${brace[1]}::${part.replace(/::\{.*$/, '')}`)
        else out.push(spec)
      }
      break
    case 'java':
      scan(/^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/gm)
      break
    case 'c':
    case 'cpp':
      scan(/^\s*#\s*include\s*["<]([^">\n]+)[">]/gm)
      break
  }
  return [...new Set(out)]
}

function splitTop(s: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '{') depth++
    if (ch === '}') depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  if (cur) parts.push(cur)
  return parts.filter(Boolean)
}

/** everything the resolver needs to know about the repo (paths are repo-relative, `/`-separated) */
export interface RepoIndex {
  files: Set<string>
  /** basename → paths */
  byBase: Map<string, string[]>
  /** dir → code files directly inside */
  byDir: Map<string, string[]>
  /** npm workspace package name → entry file */
  packages: Map<string, { dir: string; entry?: string }>
  /** dotted Python module → file */
  pyModules: Map<string, string>
  /** Go module path (from go.mod) → its directory ('' = repo root) */
  goModules: Array<{ module: string; dir: string }>
}

const TS_EXT = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs']

export function buildIndex(files: string[], extra: { packages?: Map<string, { dir: string; entry?: string }>; goModules?: Array<{ module: string; dir: string }> } = {}): RepoIndex {
  const set = new Set(files)
  const byBase = new Map<string, string[]>()
  const byDir = new Map<string, string[]>()
  const pyModules = new Map<string, string>()
  for (const f of files) {
    const base = f.slice(f.lastIndexOf('/') + 1)
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
    ;(byBase.get(base) ?? byBase.set(base, []).get(base)!).push(f)
    ;(byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(f)
    if (/\.pyi?$/.test(f)) {
      const parts = f.replace(/\.pyi?$/, '').split('/')
      if (parts[parts.length - 1] === '__init__') parts.pop()
      // register the full dotted path and the one below each source root (src/, lib/, python/ …)
      for (let k = 0; k < parts.length; k++) {
        const mod = parts.slice(k).join('.')
        if (mod && (k === 0 || ['src', 'lib', 'python', 'py'].includes(parts[k - 1]!) || !pyModules.has(mod))) {
          if (!pyModules.has(mod) || k === 0) pyModules.set(mod, f)
        }
      }
    }
  }
  return { files: set, byBase, byDir, packages: extra.packages ?? new Map(), pyModules, goModules: extra.goModules ?? [] }
}

const first = (idx: RepoIndex, candidates: string[]) => candidates.find((c) => idx.files.has(c))

function tsCandidates(p: string): string[] {
  const out = [p]
  const noJs = p.replace(/\.(?:[mc]?js|jsx)$/, '')
  for (const e of TS_EXT) out.push(noJs + e)
  for (const e of TS_EXT) out.push(`${noJs}/index${e}`)
  return out
}

/** repo files an import points to (empty when it leaves the repo) */
export function resolveImport(spec: string, from: string, lang: CodeLang, idx: RepoIndex): string[] {
  const dir = path.dirname(from) === '.' ? '' : path.dirname(from)
  const norm = (p: string) => path.normalize(p).replace(/^\.\//, '')
  switch (lang) {
    case 'ts':
    case 'js': {
      if (spec.startsWith('.')) {
        const hit = first(idx, tsCandidates(norm(path.join(dir || '.', spec))))
        return hit ? [hit] : []
      }
      // a workspace package (`@ode/core`, `@ode/core/sub`)
      const m = /^((?:@[^/]+\/)?[^/]+)(?:\/(.+))?$/.exec(spec)
      const pkg = m && idx.packages.get(m[1]!)
      if (!pkg) return []
      if (m[2]) {
        const hit = first(idx, [...tsCandidates(norm(path.join(pkg.dir || '.', m[2]))), ...tsCandidates(norm(path.join(pkg.dir || '.', 'src', m[2])))])
        return hit ? [hit] : []
      }
      return pkg.entry ? [pkg.entry] : []
    }
    case 'py': {
      if (spec.startsWith('.')) {
        const dots = /^\.+/.exec(spec)![0].length
        let base = dir
        for (let k = 1; k < dots; k++) base = path.dirname(base) === '.' ? '' : path.dirname(base)
        const rest = spec.slice(dots).split('.').filter(Boolean).join('/')
        const p = rest ? (base ? `${base}/${rest}` : rest) : base
        const hit = first(idx, [`${p}.py`, `${p}.pyi`, `${p}/__init__.py`])
        return hit ? [hit] : []
      }
      const hit = idx.pyModules.get(spec)
      return hit ? [hit] : []
    }
    case 'go': {
      for (const g of idx.goModules) {
        if (spec !== g.module && !spec.startsWith(g.module + '/')) continue
        const sub = spec.slice(g.module.length + 1)
        const d = [g.dir, sub].filter(Boolean).join('/')
        return (idx.byDir.get(d) ?? []).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'))
      }
      return []
    }
    case 'rust': {
      const modFile = (base: string, name: string) => first(idx, [`${base ? base + '/' : ''}${name}.rs`, `${base ? base + '/' : ''}${name}/mod.rs`])
      if (/^\w+$/.test(spec)) {
        // `mod x;` — next to lib.rs/main.rs/mod.rs, else in a folder named after this file
        const stem = path.basename(from, '.rs')
        const base = ['lib', 'main', 'mod'].includes(stem) ? dir : [dir, stem].filter(Boolean).join('/')
        const hit = modFile(base, spec)
        return hit ? [hit] : []
      }
      const parts = spec.split('::')
      let base: string
      if (parts[0] === 'crate') {
        // the crate root is the `src` folder above this file
        const i = from.lastIndexOf('src/')
        base = i >= 0 ? from.slice(0, i + 3) : dir
      } else if (parts[0] === 'super') base = path.dirname(dir) === '.' ? '' : path.dirname(dir)
      else if (parts[0] === 'self') base = dir
      else return []
      // longest module path that exists: crate::a::b::Item → src/a/b.rs, else src/a.rs
      for (let k = parts.length; k > 1; k--) {
        const segs = parts.slice(1, k)
        const hit = modFile([base, ...segs.slice(0, -1)].filter(Boolean).join('/'), segs[segs.length - 1]!)
        if (hit) return [hit]
      }
      return []
    }
    case 'java': {
      if (spec.endsWith('.*')) {
        const d = spec.slice(0, -2).replace(/\./g, '/')
        const out: string[] = []
        for (const [k, v] of idx.byDir) if (k === d || k.endsWith('/' + d)) out.push(...v.filter((f) => f.endsWith('.java')))
        return out
      }
      const parts = spec.split('.')
      // `a.b.C` or `a.b.C.Inner` (static import of a member)
      for (const n of [parts.length, parts.length - 1]) {
        const rel = parts.slice(0, n).join('/') + '.java'
        const hit = (idx.byBase.get(parts[n - 1] + '.java') ?? []).find((f) => f === rel || f.endsWith('/' + rel))
        if (hit) return [hit]
      }
      return []
    }
    case 'c':
    case 'cpp': {
      const local = norm(path.join(dir || '.', spec))
      if (idx.files.has(local)) return [local]
      const base = spec.slice(spec.lastIndexOf('/') + 1)
      const hits = (idx.byBase.get(base) ?? []).filter((f) => f === spec || f.endsWith('/' + spec))
      return hits.length === 1 ? hits : hits.slice(0, 1)
    }
  }
}
