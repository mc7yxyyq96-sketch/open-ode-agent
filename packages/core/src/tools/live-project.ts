import { createHash } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { init as lexerReady, parse as imports } from 'es-module-lexer'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { LiveAsset, LiveProject, LiveStack } from '../live-types'
import { validLiveStack } from './live-stack'
import { frameworkProject } from './framework-project'
import { isSecretFile } from '../permission/engine'
import { redactSecrets } from '../secrets/redact'
import { redactAs } from '../secrets/redact-kinds'
import { checkBrowserText } from './work-browser'
import { readWorkspaceBytes, sensitiveColumn, WorkspaceReadError } from './work-read'

type Allow = (absolute: string) => boolean
type Use = 'image' | 'stylesheet' | 'script' | 'cssAsset'
type Link = (reference: string | undefined, use: Use) => void

const MAX_FILES = 96
const MAX_BYTES = 8 * 1024 * 1024
const html = /\.html?$/i
const types: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', otf: 'font/otf', ttf: 'font/ttf',
}
const mimeFor = (file: string) => {
  const ext = path.posix.extname(file).slice(1).toLowerCase()
  return Object.hasOwn(types, ext) ? types[ext] : undefined
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new WorkspaceReadError(message)
}

// In addition to the workspace Read rules, exclude browser path aliases and
// dependency, private and metadata directories. Apply this to discovery too.
export function publicPath(file: string) {
  return file.length <= 512 && !/[\\%?:#*<>"|\p{Cc}\p{Cf}]/u.test(file) && redactSecrets(file) === file &&
    file.split('/').every(part => part && !part.startsWith('.') && part.trim() === part && !part.endsWith('.') &&
      !/^(?:node_modules|private|secrets?|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) &&
      !isSecretFile(part) && !sensitiveColumn(part))
}

// Resolve dependencies within the entry's containing folder, the virtual
// origin's web root. Reject attempts to walk above it instead of silently
// clamping them to the root. Never use arbitrary browser requests as paths.
function localReference(parent: string, raw: string) {
  const ref = raw.trim().split(/[?#]/, 1)[0]!
  if (!ref || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(ref)) return
  check(ref.length <= 1536 && !/[\\\p{Cc}\p{Cf}]|%(?:2f|5c|2e)/iu.test(ref), 'Invalid project resource path.')
  const parts = ref.startsWith('/') ? [] : parent.split('/').slice(0, -1)
  for (const part of decodeURIComponent(ref).split('/')) {
    if (part === '.') continue
    if (part === '..') {
      check(parts.length, 'A resource is outside the preview root.')
      parts.pop()
    } else if (part) parts.push(part)
  }
  return parts.join('/')
}

// CSS strings/comments that merely mention a link do not grant access.
// Only literal @import and url() resources are eligible.
function cssLinks(text: string, add: Link) {
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|@import\s+(?:"([^"]+)"|'([^']+)')|\burl\(\s*(?:"([^"]+)"|'([^']+)'|([^\s"')]+))\s*\)/gi
  for (const [, a, b, c, d, e] of text.matchAll(tokens)) {
    if (a || b) add(a ?? b, 'stylesheet')
    else if (c || d || e) add(c ?? d ?? e, 'cssAsset')
  }
}

function scriptLinks(text: string, add: Link) {
  // No project code is evaluated in the host. A syntax error can occur
  // mid-edit. Chromium will report it without opening an unlisted file.
  let records: ReturnType<typeof imports>[0]
  try { [records] = imports(text) } catch { return }
  for (const { n } of records) {
    if (n && /^(?:\.{1,2}\/|\/)/.test(n)) add(n, 'script')
  }
}

function markupLinks(text: string, add: Link) {
  check(text.split('<', 12002).length <= 12001, 'Too many elements for live preview.')
  const queue: DefaultTreeAdapterTypes.Node[] = [parse(text)]
  for (const node of queue) {
    if (!('childNodes' in node)) continue
    for (const child of node.childNodes) queue.push(child)
    if (!('tagName' in node)) continue
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value
    const body = () => node.childNodes.map(c => 'value' in c ? c.value : '').join('')
    const tag = node.tagName
    const style = attr('style')
    if (style) cssLinks(style, add)
    if (tag === 'style') cssLinks(body(), add)
    if (tag === 'script') {
      const src = attr('src')
      if (src) add(src, 'script')
      else if (!attr('type') || /^(?:module|(?:text|application)\/javascript)$/i.test(attr('type')!)) scriptLinks(body(), add)
    }
    if (tag === 'link') {
      const rel = attr('rel')?.toLowerCase().split(/\s+/)
      if (rel?.includes('stylesheet')) add(attr('href'), 'stylesheet')
      if (rel?.includes('modulepreload')) add(attr('href'), 'script')
    }
    if (tag === 'image' || tag === 'use') add(attr('href'), 'image')
    if (tag === 'img' || tag === 'source') {
      add(attr('src'), 'image')
      const set = attr('srcset')
      if (set && !/data:/i.test(set))
        for (const item of set.split(',')) add(item.trim().split(/\s+/, 1)[0], 'image')
    }
  }
}

function binaryHeader(bytes: Buffer, mime: string) {
  const mark = bytes.subarray(0, 4).toString('latin1')
  switch (mime) {
    case 'image/png': return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    case 'image/jpeg': return mark.startsWith('\xff\xd8\xff')
    case 'image/gif': return mark === 'GIF8'
    case 'image/webp': return mark === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
    case 'image/x-icon': return mark === '\0\0\x01\0'
    case 'font/woff2': return mark === 'wOF2'
    case 'font/woff': return mark === 'wOFF'
    case 'font/otf': return mark === 'OTTO'
    case 'font/ttf': return mark === '\0\x01\0\0' || mark === 'true'
    default: return false
  }
}

// Optional read-only source for a pinned commit. Its provider must resolve
// only regular blobs, never symlinks, submodules or paths in a checkout.
type BlobRead = (file: string) => Promise<Buffer>

function readRule(cwd: string, root: string, canRead: Allow) {
  return (file: string) => canRead(path.join(cwd, file)) && (cwd === root || canRead(path.join(root, file)))
}

async function snapshot(cwd: string, entry: string, canRead: Allow, blob?: BlobRead, stack?: LiveStack): Promise<LiveProject> {
  check(path.isAbsolute(cwd) && typeof entry === 'string' && html.test(entry) && publicPath(entry), 'Choose a local project HTML file.')
  const ctx = { cwd, readFiles: new Set<string>(), readDenied: (abs: string) => !canRead(abs) }
  const allowed = blob && readRule(cwd, await realpath(cwd), canRead)
  async function read(file: string) {
    if (!blob || !allowed) return readWorkspaceBytes(ctx, file, 'Read')
    check(redactAs(redactAs(file, 'command'), 'output') === file && allowed(file), 'Restricted project resource.')
    const bytes = await blob(file)
    check(bytes.length <= 1024 * 1024 && allowed(file), 'Restricted project resource.')
    return { bytes, unchanged: async () => allowed(file) }
  }
  const prefix = entry.slice(0, entry.lastIndexOf('/') + 1)
  const pending = new Set([entry])
  const assets = new Map<string, LiveAsset>()
  const checks: (() => Promise<boolean>)[] = []
  const current = async () => (await Promise.all(checks.map(check => check()))).every(Boolean)
  const hash = createHash('sha256').update(JSON.stringify(entry))
  let total = 0
  let references = 0
  await lexerReady
  for (const file of pending) {
    const mime = mimeFor(file)!
    const { bytes, unchanged } = await read(file)
    total += bytes.length
    check(total <= MAX_BYTES, 'Live preview is limited to 8 MiB.')
    checks.push(unchanged)
    hash.update(JSON.stringify([file, mime, bytes.length])).update(bytes)
    assets.set(file, { bytes, mime })
    const add: Link = (value, use) => {
      if (!value) return
      check(++references <= 4096, 'Too many project references.')
      const ref = localReference(file.slice(prefix.length), value)
      if (!ref) return
      const name = prefix + ref
      const kind = mimeFor(name)
      if (!kind) return
      if (use === 'image' && !kind.startsWith('image/')) return
      if (use === 'script' && kind !== 'text/javascript') return
      if (use === 'stylesheet' && kind !== 'text/css') return
      if (use === 'cssAsset' && !/^(?:image\/|font\/|text\/css)/.test(kind)) return
      check(publicPath(name), 'Restricted project resource.')
      pending.add(name)
      check(pending.size <= MAX_FILES, 'Live preview is limited to 96 files.')
    }
    if (mime.startsWith('text/') || mime === 'image/svg+xml') {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      check(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text), 'Preview files must be plain UTF-8 text.')
      checkBrowserText(text)
      if (mime === 'text/javascript') scriptLinks(text, add)
      else if (mime === 'text/css') cssLinks(text, add)
      else markupLinks(text, add)
    } else {
      check(binaryHeader(bytes, mime), 'Invalid image or font format.')
      const text = bytes.toString('utf8')
      check(redactSecrets(text) === text, 'Sensitive resource.')
    }
  }
  // Only explicitly named server files are copied. In particular, do not follow
  // imports from either executable or copy dependencies from the user's home.
  if (stack) {
    check(validLiveStack(stack), 'Invalid Node entry points.')
    const files = [stack.frontend, stack.backend, ...(stack.files ?? [])]
    hash.update(JSON.stringify(['node-pair-v1', ...files]))
    for (const file of files) {
      check(publicPath(file) && !assets.has(file) && assets.size < MAX_FILES, 'Invalid or overlapping server resource.')
      const { bytes, unchanged } = await read(file)
      total += bytes.length
      check(total <= MAX_BYTES, 'Live preview is limited to 8 MiB.')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      check(!text.includes('\0'), 'Use text files for server resources.')
      checkBrowserText(text)
      checks.push(unchanged)
      hash.update(JSON.stringify([file, bytes.length])).update(bytes)
      assets.set(file, { bytes, mime: 'application/octet-stream' })
    }
  }
  check(await current(), 'The project changed while loading. Try again.')
  return { entry, digest: hash.digest('hex'), assets, current, ...(stack && { stack }) }
}

export async function loadLiveProject(cwd: string, entry: string, canRead: Allow, blob?: BlobRead, stack?: LiveStack,
  names?: Iterable<string>): Promise<LiveProject> {
  try {
    const selected = stack && structuredClone(stack)
    if (selected?.framework) return await frameworkProject(cwd, entry, selected, canRead, publicPath, blob, names)
    return await snapshot(cwd, entry, canRead, blob, selected)
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('Cannot read a live preview resource. Check local paths, encoding and permissions.')
  }
}

// This is only a bounded picker. Opening a candidate always goes through
// loadLiveProject, including all of its dependencies and fresh read checks.
export async function listLiveEntries(cwd: string, canRead: Allow, blobs?: Iterable<string>): Promise<string[]> {
  if (!path.isAbsolute(cwd)) return []
  const root = await realpath(cwd).catch(() => undefined)
  if (!root) return []
  const allowed = readRule(cwd, root, canRead)
  const directories = blobs ? [] : ['']
  const result: string[] = []
  let seen = 0
  if (blobs) {
    for (const file of blobs) {
      if (++seen > 4096 || result.length >= 64) break
      if (!html.test(file) || !publicPath(file)) continue
      const parts = file.split('/')
      if (parts.length <= 5 && parts.every((_, i) => allowed(parts.slice(0, i).join('/')))) result.push(file)
    }
  }
  for (const parent of directories) {
    if (seen >= 4096 || result.length >= 64) break
    const abs = path.join(root, parent)
    try {
      if (!allowed(parent) || (await realpath(abs)) !== abs) continue
      const before = await lstat(abs)
      if (!before.isDirectory()) continue
      const children: string[] = []
      const pages: string[] = []
      for await (const child of await opendir(abs)) {
        if (++seen > 4096) break
        if (!child.isDirectory() && !(child.isFile() && html.test(child.name))) continue
        const name = parent ? parent + '/' + child.name : child.name
        if (!publicPath(name) || !allowed(name)) continue
        if (child.isDirectory()) {
          if (name.split('/').length <= 4) children.push(name)
          continue
        }
        const st = await lstat(path.join(root, name))
        if (st.isFile() && st.nlink === 1 && st.size <= 1024 * 1024) pages.push(name)
      }
      const after = await lstat(abs)
      if (!allowed(parent) || before.dev !== after.dev || before.ino !== after.ino || (await realpath(abs)) !== abs) continue
      result.push(...pages)
      directories.push(...children.sort().slice(0, 96 - directories.length))
    } catch { /* Unreadable or concurrently removed folder. */ }
  }
  const rank = (name: string) => name === 'index.html' ? 0 : /^(?:dist|build|public|out)\/index\.html$/i.test(name) ? 1 :
    /(?:^|\/)index\.html?$/i.test(name) ? 2 : 3
  return result.filter(allowed).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 24)
}
