import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { LiveAsset, LiveFramework, LiveStack } from '../live-types'
import { isSecretFile } from '../permission/engine'
import { redactSecrets } from '../secrets/redact'
import { checkBrowserText } from './work-browser'
import { readWorkspaceBytes, sensitiveColumn } from './work-read'

const omitted = /^(?:node_modules|vendor|dist|out|build|coverage|target|venv|__pycache__|__tests__|tests?|e2e|migrations|__snapshots__|private|secrets?|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const segment = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u
const publicPart = (s: string) => !s.endsWith('.') && !omitted.test(s) && !isSecretFile(s) && !sensitiveColumn(s)
const publicPath = (name: string) => name.length <= 512 && name.split('/').every(s => segment.test(s) && publicPart(s)) &&
  redactSecrets(name) === name
const modulePath = (s: string) => /(?:^|\/)[A-Za-z_]\w*\.py$/.test(s) && s !== '__init__.py' && publicPath(s)
const variable = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z_]\w{0,127}$/.test(s) &&
  !sensitiveColumn(s) && redactSecrets(s) === s

/** These are references to project files and an object name. No scripts,
 * commands, paths to executables or other launch parameters cross this API. */
export function validFrameworkStack(value: unknown): value is LiveStack {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      !Object.keys(value).every(k => ['framework', 'frontend', 'backend', 'app'].includes(k))) return false
  const { framework, frontend, backend, app } = value as LiveStack
  if (typeof frontend !== 'string' || typeof backend !== 'string') return false
  if (backend ? !modulePath(backend) || !variable(app) : app !== undefined) return false
  if (framework === 'fastapi') return !frontend && !!backend
  return (framework === 'next' || framework === 'vite') && /(?:^|\/)package\.json$/.test(frontend) && publicPath(frontend)
}

export function frameworkEntry(stack: LiveStack): string {
  if (stack.framework === 'fastapi') return stack.backend
  return stack.framework === 'vite' ? stack.frontend.slice(0, -'package.json'.length) + 'index.html' : stack.frontend
}

/** React's key={row.id} is data binding, not a shell assignment. Preserve
 * every value for the original secret and output checks, including JSX. */
export function checkFrameworkSource(file: string, source: string) {
  if (/\.[jt]sx?$/i.test(file) && redactSecrets(source) === source)
    checkBrowserText(source.replace(/(\s)key=(?=\{\s*[\w$]+(?:\.[\w$]+)*\s*\})/g, '$1reactId='))
  else checkBrowserText(source)
}

function sourceText(bytes: Buffer, file = '') {
  if (bytes.length > 1024 * 1024) throw new Error('Source too large')
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (source.includes('\0')) throw new Error('Binary source')
  checkFrameworkSource(file, source)
  return source
}

// Keep module-level statements only. Hide strings (including docstrings) and
// comments before matching imports and assignments. Never import a module or
// invoke the user's Python interpreter during discovery.
function* statements(text: string) {
  const source = text.replace(/\r\n?/g, '\n') + '\n'
  let line = '', depth = 0
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === '#') {
      i = source.indexOf('\n', i) - 1
    } else if (ch === "'" || ch === '"') {
      const quote = source.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
      line += '""'
      i += quote.length
      while (i < source.length && !source.startsWith(quote, i)) {
        if (source[i] === '\\') i++
        i++
      }
      i += quote.length - 1
    } else if (ch === '\\' && source[i + 1] === '\n') {
      line += ' '
      i++
    } else if (ch === '\n' && !depth) {
      if (line && !/^\s/.test(line)) {
        // A compound statement may contain several indented statements
        // on its first line, e.g. if DEBUG: x = 1; app = FastAPI().
        if (/^(?:async|class|def|if|else|elif|try|except|finally|for|with|while)\b/.test(line)) yield line
        else for (const statement of line.split(';')) yield statement.trim()
      }
      line = ''
    } else {
      if ('([{'.includes(ch)) depth++
      if (')]}'.includes(ch)) depth = Math.max(0, depth - 1)
      line += ch === '\n' ? ' ' : ch
    }
  }
}

function fastApiApps(source: string) {
  const constructors = new Set<string>()
  const apps = new Set<string>()
  if (!source.includes('fastapi') || !source.includes('FastAPI')) return apps
  for (const line of statements(source)) {
    const imports = /^(from\s+fastapi(?:\.applications)?\s+)?import\s+(.+)$/.exec(line)
    if (imports) {
      for (const item of imports[2]!.replace(/[()]/g, '').split(',')) {
        const name = /^(FastAPI|fastapi)(?:\s+as\s+([a-zA-Z_]\w*))?$/.exec(item.trim())
        if (name?.[1] === 'FastAPI' && imports[1]) constructors.add(name[2] ?? 'FastAPI')
        if (name?.[1] === 'fastapi' && !imports[1]) constructors.add((name[2] ?? 'fastapi') + '.FastAPI')
      }
      continue
    }
    const match = /^([a-zA-Z_]\w*)\s*(?::\s*[\w.]+\s*)?=\s*([\w.]+)\s*\(/.exec(line)
    if (match && constructors.has(match[2]!) && variable(match[1])) apps.add(match[1])
  }
  return apps
}

const nextPage = /^(?:src\/)?(?:app\/(?:\([\p{L}\p{N}_.-]+\)\/)*page|pages\/index)\.[jt]sx?$/u
function frontends(manifest: string, json: string, paths: Iterable<string>) {
  const pkg = JSON.parse(json)
  const uses = (name: string) => [pkg?.dependencies, pkg?.devDependencies].some(deps =>
    deps && typeof deps === 'object' && Object.hasOwn(deps, name) && typeof deps[name] === 'string' && deps[name].trim())
  const prefix = manifest.slice(0, -'package.json'.length)
  const result = new Map<'vite' | 'next', string>()
  const vite = uses('vite'), next = uses('next')
  if (!vite && !next) return result
  for (const file of paths) {
    if (!file.startsWith(prefix)) continue
    const relative = file.slice(prefix.length)
    if (next && nextPage.test(relative)) result.set('next', file)
    if (vite && relative === 'index.html') result.set('vite', file)
  }
  return result
}

/** Recheck the selected identity against the actual approved snapshot.
 * Discovery results are suggestions, never an authorization to run code. */
export function matchesFrameworkSource(stack: LiveStack, assets: ReadonlyMap<string, LiveAsset>): boolean {
  if (!validFrameworkStack(stack)) return false
  try {
    if (stack.backend && !fastApiApps(sourceText(assets.get(stack.backend)!.bytes)).has(stack.app!)) return false
    if (stack.framework === 'fastapi') return true
    return frontends(stack.frontend, sourceText(assets.get(stack.frontend)!.bytes), assets.keys()).has(stack.framework!)
  } catch { return false }
}

type Allowed = (relative: string) => boolean
const routeGroup = /^\([\p{L}\p{N}_.-]+\)$/u
const fileName = /(?:^|\/)(?:package\.json|index\.html|(?:index|page)\.[jt]sx?|[A-Za-z_]\w*\.py)$/
function eligible(name: string) {
  const parts = name.split('/')
  return name.length <= 512 && parts.length <= 9 && parts.every(part =>
    (segment.test(part) || routeGroup.test(part)) && publicPart(part)) && redactSecrets(name) === name
}

async function candidates(root: string, allowed: Allowed, names?: Iterable<string>) {
  const result = new Set<string>()
  const directories = names ? [] : ['']
  let seen = 0
  if (names) {
    for (const f of names) {
      if (++seen > 4096) break
      if (fileName.test(f) && eligible(f) && allowed(f)) result.add(f)
    }
  }
  for (const parent of directories) {
    if (seen >= 4096) break
    const folder = path.join(root, parent)
    try {
      if (!allowed(parent) || await realpath(folder) !== folder) continue
      const before = await lstat(folder)
      if (!before.isDirectory()) continue
      const files: string[] = [], children: string[] = []
      for await (const entry of await opendir(folder)) {
        if (++seen > 4096) break
        if (!entry.isDirectory() && !(entry.isFile() && fileName.test(entry.name))) continue
        const name = parent ? parent + '/' + entry.name : entry.name
        if (!eligible(name) || !allowed(name)) continue
        if (entry.isDirectory()) children.push(name)
        else files.push(name)
      }
      const after = await lstat(folder)
      if (before.dev !== after.dev || before.ino !== after.ino || await realpath(folder) !== folder || !allowed(parent)) continue
      for (const f of files) result.add(f)
      directories.push(...children.sort().slice(0, 128 - directories.length))
    } catch { /* Folder removed or unreadable. */ }
  }
  return [...result].sort()
}

export async function discoverLiveFrameworks(cwd: string, allowed: (absolute: string) => boolean,
  names?: Iterable<string>, read?: (file: string) => Promise<Buffer>): Promise<LiveFramework[]> {
  if (!path.isAbsolute(cwd) || !!names !== !!read) return []
  const root = await realpath(cwd).catch(() => undefined)
  if (!root) return []
  const permitted = (file: string) => {
    const parts = file ? file.split('/') : []
    for (let i = 0; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/')
      if (!allowed(path.join(cwd, name)) || (root !== cwd && !allowed(path.join(root!, name)))) return false
    }
    return true
  }
  const files = await candidates(root, permitted, names)
  const ctx = { cwd, readFiles: new Set<string>(), readDenied: (file: string) => !allowed(file) }
  let budget = 8 * 1024 * 1024
  async function text(file: string) {
    if (budget <= 0 || !permitted(file)) return
    try {
      const bytes = read ? await read(file) : (await readWorkspaceBytes(ctx, file, 'Read')).bytes
      budget -= bytes.length
      if (budget >= 0 && permitted(file)) return sourceText(bytes, file)
    } catch { /* Skip a malformed, sensitive or currently changing source. */ }
  }

  const web: LiveStack[] = [], api: LiveStack[] = []
  const routes = new Map<string, string>()
  for (const frontend of files.filter(f => /(?:^|\/)package\.json$/.test(f) && publicPath(f)).slice(0, 16)) {
    const manifest = await text(frontend)
    if (!manifest) continue
    try {
      for (const [framework, route] of frontends(frontend, manifest, files)) {
        if (await text(route) === undefined || !permitted(frontend)) continue
        web.push({ frontend, backend: '', framework })
        routes.set(framework + ':' + frontend, route)
      }
    } catch { /* Ignore invalid JSON. */ }
    if (web.length >= 8) break
  }
  const rank = (name: string) => /(?:^|\/)(?:main|app|server|api)\.py$/.test(name) ? 0 : 1
  const modules = files.filter(f => f.endsWith('.py') && modulePath(f) && !/(?:^|\/)(?:tests?\/|test_|conftest\.py)|_test\.py$/.test(f))
  for (const backend of modules.sort((a, b) => rank(a) - rank(b)).slice(0, 48)) {
    const source = await text(backend)
    if (source) for (const app of fastApiApps(source)) {
      api.push({ framework: 'fastapi', backend, frontend: '', app })
      if (api.length >= 8) break
    }
    if (api.length >= 8) break
  }
  const fronts = web.filter(s => permitted(s.frontend) && permitted(routes.get(s.framework + ':' + s.frontend)!)).slice(0, 8)
  const backs = api.filter(s => permitted(s.backend))
  // Prefer siblings in a collection of projects. A distant API remains an
  // explicit option, and neither side requires the other to be present.
  function distance({ frontend, backend }: LiveStack) {
    const left = frontend.split('/'), right = backend.split('/')
    let i = 0
    while (i < left.length && left[i] === right[i]) i++
    return left.length + right.length - 2 * i
  }
  const pairs = fronts.flatMap(front => backs.map(({ backend, app }) => ({ ...front, backend, app })))
    .sort((a, b) => distance(a) - distance(b))
  return [...pairs.slice(0, 8), ...fronts, ...backs].map(stack => ({ entry: frameworkEntry(stack), stack }))
}
