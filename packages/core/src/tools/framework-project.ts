import { createHash } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { LiveAsset, LiveProject, LiveStack } from '../live-types'
import { checkFrameworkSource, frameworkEntry, matchesFrameworkSource, validFrameworkStack } from './framework-discovery'
import { readWorkspaceBytes, WorkspaceReadError } from './work-read'

export const FRAMEWORK_FILES = 512
const skipped = /^(?:node_modules|venv|__pycache__|dist|out|build|coverage|__tests__|tests?|e2e|vendor|target|migrations|__snapshots__)$/i
const staticAsset = /\.(?:woff2?|ttf|otf|ico|png|webp|jpe?g|gif|avif)$/i
const web = /\.(?:[cm]?[jt]sx?|[ps]?css|sass|less|styl|html?|svg|json|mdx|vue|svelte|astro)$/i
const ignored = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|.*\.(?:test|spec)\.[cm]?[jt]sx?)$/i
const fail = () => new WorkspaceReadError('The framework snapshot is unavailable. Check entry points, dependencies, file sizes and permissions.')
const folder = (file: string) => file.slice(0, file.lastIndexOf('/') + 1)
type Read = (file: string) => Promise<Buffer>

// The filesystem, stored commits and pre-merge checks use one file filter.
export function frameworkFiles(stack: LiveStack, publicPath: (name: string) => boolean) {
  const front = folder(stack.frontend), back = folder(stack.backend)
  return (file: string) => {
    if (ignored.test(file) || !publicPath(file) || file.split('/').some(x => skipped.test(x))) return false
    if (stack.frontend && file.startsWith(front) && (staticAsset.test(file) || web.test(file))) return true
    if (!stack.backend || !file.startsWith(back)) return false
    const rel = file.slice(back.length)
    return /\.py$/i.test(rel) || (/^(templates|static)\//.test(rel) && (web.test(rel) || staticAsset.test(rel)))
  }
}

export async function frameworkProject(cwd: string, entry: string, stack: LiveStack,
  canRead: (absolute: string) => boolean, publicPath: (rel: string) => boolean,
  blob?: Read, names?: Iterable<string>): Promise<LiveProject> {
  if (!path.isAbsolute(cwd) || !validFrameworkStack(stack) || frameworkEntry(stack) !== entry ||
      (!!blob !== !!names)) throw fail()
  const root = await realpath(cwd)
  const allowed = (file: string) => canRead(path.join(cwd, file)) && (cwd === root || canRead(path.join(root, file)))
  const roots = new Set([stack.frontend, stack.backend].filter(Boolean).map(folder))
  const eligible = frameworkFiles(stack, publicPath)
  const gitNames = names && Array.from(names)
  const collect = async () => {
    const files = new Set<string>()
    let seen = 0
    const add = (name: string) => {
      if (!eligible(name)) return
      if (!allowed(name) || files.size >= FRAMEWORK_FILES) throw fail()
      files.add(name)
    }
    if (gitNames) {
      for (const name of gitNames) add(name)
    } else {
      const todo = [...roots].filter(dir => ![...roots].some(other => dir !== other && dir.startsWith(other)))
      for (const dir of todo) {
        const normalized = path.resolve(root, dir)
        if ((dir && !publicPath(dir.slice(0, -1))) || !allowed(dir) || await realpath(normalized) !== normalized) throw fail()
        const before = await lstat(normalized)
        if (!before.isDirectory()) throw fail()
        for await (const item of await opendir(normalized)) {
          if (++seen > 8192) throw fail()
          const name = dir + item.name
          if (item.name.startsWith('.') || skipped.test(item.name)) continue
          if (item.isDirectory()) {
            if (!publicPath(name)) continue
            if (todo.length >= 512 || name.split('/').length > 16) throw fail()
            todo.push(name + '/')
          } else if (item.isFile()) add(name)
          else if (eligible(name)) throw fail()
        }
        const after = await lstat(normalized)
        if (before.dev !== after.dev || before.ino !== after.ino || await realpath(normalized) !== normalized) throw fail()
      }
    }
    const list = [...files].sort()
    if (new Set(list.map(n => n.normalize().toLowerCase())).size !== list.length) throw fail()
    return list
  }

  const files = await collect()
  const hash = createHash('sha256').update(JSON.stringify(['framework-v1', entry, stack.framework, stack.frontend, stack.backend, stack.app]))
  const assets = new Map<string, LiveAsset>()
  const checks: Array<() => Promise<boolean>> = []
  const ctx = { cwd, readFiles: new Set<string>(), readDenied: (abs: string) => !canRead(abs) }
  let total = 0
  for (const file of files) {
    if (!allowed(file)) throw fail()
    const input = blob ? { bytes: await blob(file), unchanged: async () => allowed(file) }
      : await readWorkspaceBytes(ctx, file, 'Read')
    const { bytes } = input
    if (!allowed(file) || bytes.length > 1024 * 1024 || (total += bytes.length) > 24 * 1024 * 1024) throw fail()
    if (!staticAsset.test(file)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (text.includes('\0')) throw fail()
      checkFrameworkSource(file, text)
    }
    hash.update(JSON.stringify([file, bytes.length])).update(bytes)
    // Framework resources can only be obtained from the approved running
    // service. Never use a Python file or server manifest as a document.
    assets.set(file, { bytes, mime: 'application/octet-stream' })
    checks.push(input.unchanged)
  }
  if (!matchesFrameworkSource(stack, assets)) throw fail()
  const current = async () => {
    try {
      const now = await collect()
      if (now.length !== files.length || now.some((name, i) => name !== files[i])) return false
      for (let i = 0; i < checks.length; i += 16)
        if (!(await Promise.all(checks.slice(i, i + 16).map(check => check()))).every(Boolean)) return false
      return true
    } catch { return false }
  }
  if (!await current()) throw fail()
  return { entry, stack, assets, current, frameworkRoot: root, digest: hash.digest('hex') }
}
