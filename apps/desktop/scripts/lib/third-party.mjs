// BL-203e: third-party notices that ship inside the installers (resources/THIRD_PARTY_NOTICES.txt + a JSON list for
// About → Open-source licenses). Walks the packages the desktop app can bundle (its dependencies, the bundled
// devDependencies such as React, and every @ode/* workspace package's dependencies, recursively, following the
// pnpm layout) and collects each one's license id, LICENSE/COPYING text and NOTICE text. Over-including is fine,
// missing one is not. NOTICE files are kept as Apache-2.0 §4(d) requires. Pure apart from reading files; unit-tested in test/third-party.test.ts.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** devDependencies that are build/test tools only: their code never ends up in out/ or app.asar. */
export const BUILD_ONLY = ['electron', 'electron-builder', 'electron-vite', 'vite', '@vitejs/plugin-react', 'playwright', 'typescript', 'vitest', 'tsx']
export const isBuildOnly = (name) => BUILD_ONLY.includes(name) || name.startsWith('@types/')

/** Where the generated files live before electron-builder copies them to resources/ (gitignored). */
export const NOTICES_DIR = 'build/third-party'
export const NOTICES_TXT = 'THIRD_PARTY_NOTICES.txt'
export const NOTICES_JSON = 'third-party-licenses.json'

const LICENSE_RE = /^(licen[cs]e|copying)(\b|[._-])/i
const NOTICE_RE = /^notice(\b|[._-])/i

/** Normalises package.json `license` / legacy `licenses` into one SPDX-ish string. */
export function licenseId(pkg) {
  const l = pkg?.license
  if (typeof l === 'string' && l.trim()) return l.trim()
  if (l && typeof l === 'object' && typeof l.type === 'string') return l.type
  if (Array.isArray(pkg?.licenses) && pkg.licenses.length) {
    const ids = pkg.licenses.map((x) => (typeof x === 'string' ? x : x?.type)).filter(Boolean)
    if (ids.length) return ids.length > 1 ? `(${ids.join(' OR ')})` : ids[0]
  }
  return 'UNKNOWN'
}

function readFirst(dir, re) {
  let names = []
  try {
    names = readdirSync(dir).filter((n) => re.test(n)).sort((a, b) => a.length - b.length || a.localeCompare(b))
  } catch {
    return undefined
  }
  for (const n of names) {
    try {
      const t = readFileSync(join(dir, n), 'utf8').replace(/\r\n/g, '\n').trim()
      if (t) return t
    } catch {
      /* a directory named LICENSES/ etc. */
    }
  }
  return undefined
}

/** Node-style lookup of `<name>/package.json` from `fromDir` upwards (works with pnpm's symlinked layout). */
export function findPackageDir(name, fromDir) {
  let d = fromDir
  for (;;) {
    const p = join(d, 'node_modules', name, 'package.json')
    if (existsSync(p)) return realpathSync(dirname(p))
    const up = dirname(d)
    if (up === d) return undefined
    d = up
  }
}

const repoUrl = (pkg) => {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  const u = (r ?? pkg.homepage ?? '').replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://')
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) return `https://github.com/${u}`
  if (/^github:/.test(u)) return `https://github.com/${u.slice(7)}`
  return /^https?:\/\//.test(u) ? u : undefined
}

/**
 * Collects the third-party packages reachable from the desktop app. `appDir` = apps/desktop. Workspace packages
 * (@ode/*) are followed but not listed.
 * Returns { packages: [{ name, version, license, repository?, licenseText?, noticeText? }], missing: [] }.
 */
export function collectThirdParty(appDir) {
  const root = realpathSync(appDir)
  const self = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const seen = new Map()
  const missing = []
  const queue = []
  const enqueue = (pkg, dir, { dev = false } = {}) => {
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}), ...(dev ? pkg.devDependencies ?? {} : {}) }
    for (const name of Object.keys(deps)) if (!(dev && isBuildOnly(name))) queue.push({ name, from: dir, optional: !!pkg.optionalDependencies?.[name] })
  }
  enqueue(self, root, { dev: true })
  while (queue.length) {
    const { name, from, optional } = queue.shift()
    const dir = findPackageDir(name, from)
    if (!dir) {
      if (!optional) missing.push(name)
      continue
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const key = `${pkg.name ?? name}@${pkg.version ?? '0.0.0'}`
    if (seen.has(key)) continue
    const workspace = !dir.includes(`${'/'}node_modules${'/'}`) && !dir.includes('\\node_modules\\')
    if (workspace) {
      seen.set(key, null)
      enqueue(pkg, dir)
      continue
    }
    seen.set(key, { name: pkg.name ?? name, version: pkg.version ?? '', license: licenseId(pkg), repository: repoUrl(pkg), licenseText: readFirst(dir, LICENSE_RE), noticeText: readFirst(dir, NOTICE_RE) })
    enqueue(pkg, dir)
  }
  const packages = [...seen.values()].filter(Boolean).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  return { packages, missing }
}

/** { 'MIT': 148, 'ISC': 18, … } sorted by count. */
export function licenseCounts(packages) {
  const m = new Map()
  for (const p of packages) m.set(p.license, (m.get(p.license) ?? 0) + 1)
  return Object.fromEntries([...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
}

const RULE = '='.repeat(78)

/** The plain-text notices file: header, then every package with its license text. */
export function noticesText(packages, { product = 'Ode Agent', version = '' } = {}) {
  const out = [
    `${product}${version ? ` ${version}` : ''}: third-party software notices`,
    '',
    `${product} includes the open-source software listed below. Each package keeps its own license; the`,
    'license id, copyright notices, license text and any NOTICE file are reproduced as found in the package.',
    'Electron and Chromium: see the LICENSE and LICENSES.chromium.html files next to the app.',
    '',
    `Packages: ${packages.length}. By license: ${Object.entries(licenseCounts(packages)).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
  ]
  for (const p of packages) {
    out.push('', RULE, `${p.name}${p.version ? ` ${p.version}` : ''}`, `License: ${p.license}`)
    if (p.repository) out.push(`Source: ${p.repository}`)
    if (p.noticeText) out.push('', '--- NOTICE ---', p.noticeText)
    out.push('', p.licenseText ? p.licenseText : `(No license file in the package; its package.json says "${p.license}".)`)
  }
  return out.join('\n') + '\n'
}

/** The JSON list the About page reads: summary + per-package texts. */
export function noticesJson(packages, { version = '', generatedAt = new Date().toISOString() } = {}) {
  return { version, generatedAt, count: packages.length, licenses: licenseCounts(packages), packages }
}
