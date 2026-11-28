// BL-203e: About → Open-source licenses. Pure module shared by the main process (reads resources/
// third-party-licenses.json, written by scripts/third-party-notices.mjs at build time), the renderer and the tests.

export type ThirdPartyPackage = { name: string; version: string; license: string; repository?: string; licenseText?: string; noticeText?: string }
export type NoticesFile = { version: string; generatedAt: string; count: number; licenses: Record<string, number>; packages: ThirdPartyPackage[] }
export type LicensesState =
  | ({ available: true; file: string } & NoticesFile)
  /** dev: not generated yet (`pnpm --filter @ode/desktop notices`); missing: an installed build without the file */
  | { available: false; reason: 'dev' | 'missing' }

/** Parses the JSON file defensively (a hand-edited or truncated file must not break the About page). */
export function parseNotices(text: string): NoticesFile | null {
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    return null
  }
  const o = j as Partial<NoticesFile>
  if (!o || !Array.isArray(o.packages)) return null
  const packages = o.packages.filter((p): p is ThirdPartyPackage => !!p && typeof p.name === 'string' && typeof p.license === 'string').map((p) => ({ ...p, version: typeof p.version === 'string' ? p.version : '' }))
  return { version: typeof o.version === 'string' ? o.version : '', generatedAt: typeof o.generatedAt === 'string' ? o.generatedAt : '', count: packages.length, licenses: countLicenses(packages), packages }
}

export function countLicenses(packages: ThirdPartyPackage[]): Record<string, number> {
  const m = new Map<string, number>()
  for (const p of packages) m.set(p.license, (m.get(p.license) ?? 0) + 1)
  return Object.fromEntries([...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
}

export const OTHER_LICENSES = '__other__'

/** The filter chips: the `n` most common licenses, then everything else as one "Other" group. */
export function licenseChips(counts: Record<string, number>, n = 4): Array<{ id: string; count: number }> {
  const all = Object.entries(counts)
  const top = all.slice(0, n).map(([id, count]) => ({ id, count }))
  const rest = all.slice(n).reduce((s, [, c]) => s + c, 0)
  return rest ? [...top, { id: OTHER_LICENSES, count: rest }] : top
}

/** Search (name, license, NOTICE text) + chip filter. */
export function filterPackages(packages: ThirdPartyPackage[], query: string, license: string | null, counts?: Record<string, number>, n = 4): ThirdPartyPackage[] {
  const q = query.trim().toLowerCase()
  const top = counts ? new Set(Object.keys(counts).slice(0, n)) : null
  return packages.filter((p) => {
    if (license === OTHER_LICENSES ? !!top?.has(p.license) : license && p.license !== license) return false
    if (!q) return true
    return p.name.toLowerCase().includes(q) || p.license.toLowerCase().includes(q) || (p.noticeText ?? '').toLowerCase().includes(q)
  })
}

/** The packages whose NOTICE must be passed on (Apache-2.0 §4(d)). */
export const withNotice = (packages: ThirdPartyPackage[]) => packages.filter((p) => p.noticeText)

/** Plain text for "Copy": one package's id, source, NOTICE and license text. */
export function packageText(p: ThirdPartyPackage): string {
  return [`${p.name}${p.version ? ` ${p.version}` : ''}`, `License: ${p.license}`, ...(p.repository ? [`Source: ${p.repository}`] : []), ...(p.noticeText ? ['', 'NOTICE', p.noticeText] : []), '', p.licenseText ?? `(No license file in the package; its package.json says "${p.license}".)`].join('\n') + '\n'
}
