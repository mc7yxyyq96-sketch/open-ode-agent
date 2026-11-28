// BL-203e: third-party notices shipped in the installers (OpenBot's Apache-2.0 NOTICE + every bundled package's
// license), the release check rule, and About → Open-source licenses.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error plain .mjs build helpers
import { collectThirdParty, findPackageDir, isBuildOnly, licenseCounts, licenseId, noticesJson, noticesText, } from '../scripts/lib/third-party.mjs'
// @ts-expect-error plain .mjs build helpers
// @ts-expect-error plain .mjs build helpers
import { countLicenses, filterPackages, licenseChips, OTHER_LICENSES, packageText, parseNotices, withNotice, type ThirdPartyPackage } from '../src/shared/licenses'
import { LicensesDialog, LicensesSection } from '../src/renderer/src/ui/Licenses'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const appDir = join(import.meta.dirname, '..')
const tmp: string[] = []
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), 'bl203e-'))
  tmp.push(d)
  return d
}
afterEach(() => {
  setLangPref('en')
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true })
})
const pkgAt = (dir: string, pkg: object, files: Record<string, string> = {}) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t)
}

describe('collecting the bundled packages', () => {
  it('a fake pnpm-style tree: nested lookup, legacy `licenses`, optional deps may be absent, required ones are reported', () => {
    const root = mk()
    const app = join(root, 'apps', 'desk')
    pkgAt(app, { name: 'desk', dependencies: { a: '1', gone: '1' }, optionalDependencies: { 'opt-missing': '1' }, devDependencies: { react: '1', vite: '1', '@types/x': '1' } })
    const store = join(root, 'node_modules', '.pnpm', 'a@1.0.0', 'node_modules')
    pkgAt(join(store, 'a'), { name: 'a', version: '1.0.0', license: { type: 'MIT' }, dependencies: { b: '2' }, repository: 'github:o/a' }, { 'LICENSE.md': 'MIT text a', NOTICE: 'Notice a' })
    pkgAt(join(store, 'b'), { name: 'b', version: '2.0.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })
    pkgAt(join(root, 'node_modules', 'react'), { name: 'react', version: '19.0.0', license: 'MIT', repository: { url: 'git+https://github.com/facebook/react.git' } }, { LICENSE: 'react license' })
    pkgAt(join(root, 'node_modules', 'vite'), { name: 'vite', version: '8.0.0', license: 'MIT' })
    // a -> symlink-free variant: put `a` where node resolution from apps/desk finds it
    pkgAt(join(root, 'node_modules', 'a'), { name: 'a', version: '1.0.0', license: 'MIT', dependencies: { b: '2' } }, { LICENSE: 'MIT text a' })
    pkgAt(join(root, 'node_modules', 'a', 'node_modules', 'b'), { name: 'b', version: '2.0.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })
    const { packages, missing } = collectThirdParty(app)
    expect(missing).toEqual(['gone'])
    expect(packages.map((p: ThirdPartyPackage) => `${p.name}@${p.version} ${p.license}`)).toEqual(['a@1.0.0 MIT', 'b@2.0.0 (MIT OR Apache-2.0)', 'react@19.0.0 MIT'])
    expect(packages.find((p: ThirdPartyPackage) => p.name === 'react').repository).toBe('https://github.com/facebook/react')
    expect(findPackageDir('b', join(root, 'node_modules', 'a'))).toContain(join('a', 'node_modules', 'b'))
  })
  it('license ids and build-only devDependencies', () => {
    expect(licenseId({ license: ' ISC ' })).toBe('ISC')
    expect(licenseId({ licenses: ['BSD-2-Clause'] })).toBe('BSD-2-Clause')
    expect(licenseId({})).toBe('UNKNOWN')
    expect(['electron', 'vite', '@types/node', 'playwright'].every(isBuildOnly)).toBe(true)
    expect(isBuildOnly('react')).toBe(false)
  })
})

const sample: ThirdPartyPackage[] = [
  { name: '@ode/openbot', version: '0.1.11', license: 'Apache-2.0', licenseText: 'Apache License\n                           Version 2.0, January 2004', noticeText: 'OpenBot\nCopyright 2026 Norbert Bodziony\n\nThis product includes software developed by Norbert Bodziony.', vendored: 'OpenBot v0.1.11 by Norbert Bodziony' },
  { name: 'react', version: '19.3.1', license: 'MIT', licenseText: 'MIT License\nCopyright (c) Meta', repository: 'https://github.com/facebook/react' },
  { name: 'zod', version: '4.6.7', license: 'MIT', licenseText: 'MIT zod' },
  { name: 'inherits', version: '2.0.4', license: 'ISC', licenseText: 'ISC' },
  { name: '@ai-sdk/provider-utils', version: '5.0.0', license: 'Apache-2.0' },
  { name: 'argparse', version: '1.0.0', license: 'Python-2.0', licenseText: 'PSF' },
  { name: 'tslib', version: '2.0.0', license: '0BSD', licenseText: '0BSD' },
]

describe('the notices file', () => {
  it('OpenBot NOTICE before its license, every package listed, Apache fallback points at the text above', () => {
    const t = noticesText(sample, { version: '0.2.0' })
    expect(t.startsWith('Ode Agent 0.2.0: third-party software notices')).toBe(true)
    expect(t).toContain('Packages: 7. By license: Apache-2.0 2, MIT 2, 0BSD 1, ISC 1, Python-2.0 1.')
    const ob = t.indexOf('@ode/openbot 0.1.11')
    expect(t.indexOf('--- NOTICE ---', ob)).toBeLessThan(t.indexOf('Version 2.0, January 2004', ob))
    for (const p of sample) expect(t).toContain(`${p.name} ${p.version}\nLicense: ${p.license}`)
    expect(t).toContain('The Apache License 2.0 text is reproduced above under @ode/openbot.')
    expect(t).toContain('LICENSES.chromium.html')
    const j = noticesJson(sample, { version: '0.2.0', generatedAt: 'x' })
    expect(j).toMatchObject({ version: '0.2.0', count: 7, licenses: licenseCounts(sample) })
  })
})


describe('shared helpers for About → Open-source licenses', () => {
  it('parseNotices tolerates junk and recounts', () => {
    expect(parseNotices('{')).toBeNull()
    expect(parseNotices('{"packages":3}')).toBeNull()
    const p = parseNotices(JSON.stringify({ version: '0.2.0', packages: [...sample, null, { name: 1 }, { name: 'x', license: 'MIT' }] }))!
    expect(p.count).toBe(8)
    expect(p.licenses.MIT).toBe(3)
    expect(p.packages.at(-1)!.version).toBe('')
  })
  it('chips: top licenses then one Other group; filter + search', () => {
    const counts = countLicenses(sample)
    const chips = licenseChips(counts, 2)
    expect(chips).toEqual([{ id: 'Apache-2.0', count: 2 }, { id: 'MIT', count: 2 }, { id: OTHER_LICENSES, count: 3 }])
    expect(filterPackages(sample, '', OTHER_LICENSES, counts, 2).map((p) => p.license)).toEqual(['ISC', 'Python-2.0', '0BSD'])
    expect(filterPackages(sample, '', 'MIT').map((p) => p.name)).toEqual(['react', 'zod'])
    expect(filterPackages(sample, 'bodziony', null).map((p) => p.name)).toEqual(['@ode/openbot'])
    expect(filterPackages(sample, '  REACT ', null).map((p) => p.name)).toEqual(['react'])
    expect(withNotice(sample).map((p) => p.name)).toEqual(['@ode/openbot'])
    expect(licenseChips({ MIT: 3 })).toEqual([{ id: 'MIT', count: 3 }])
  })
  it('Copy text carries the NOTICE and the license', () => {
    const t = packageText(sample[0]!)
    expect(t).toMatch(/^@agent\/openbot 0\.1\.11\nLicense: Apache-2\.0\n/)
    expect(t).toContain('NOTICE\nOpenBot\nCopyright 2026 Norbert Bodziony')
    expect(packageText(sample[4]!)).toContain('its package.json says "Apache-2.0"')
  })
})

describe('the UI', () => {
  const state = { available: true as const, file: '/opt/Ode Agent/resources/THIRD_PARTY_NOTICES.txt', version: '0.2.0', generatedAt: '', count: sample.length, licenses: countLicenses(sample), packages: sample }
  it('dialog: counts, chips, rows with badges, vendored first, Electron note', () => {
    const html = renderToStaticMarkup(createElement(LicensesDialog, { state, onClose() {} }))
    expect(html).toContain('Open-source licenses')
    expect(html).toContain('7 packages')
    expect(html).toContain('1 with a NOTICE')
    expect(html).toContain('as shipped with version 0.2.0')
    expect((html.match(/data-testid="tp-row"/g) ?? []).length).toBe(7)
    expect(html.indexOf('data-name="@ode/openbot"')).toBeLessThan(html.indexOf('data-name="react"'))
    expect(html).toContain('Included code')
    expect(html).toContain('data-license="__other__"')
    expect(html).toContain('LICENSES.chromium.html')
  })
  it('the About card renders only with the desktop bridge', () => {
    const w = window as unknown as { agent?: unknown }
    w.agent = undefined
    expect(renderToStaticMarkup(createElement(LicensesSection))).toBe('')
    w.agent = { licenses: { state: async () => state, open: async () => true } }
    expect(renderToStaticMarkup(createElement(LicensesSection))).toContain('data-testid="tp-section"')
    w.agent = undefined
  })
  it('zh: every string in Licenses.tsx is translated', () => {
    const src = readFileSync(join(appDir, 'src/renderer/src/ui/Licenses.tsx'), 'utf8')
    const keys = [...src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]!)
    expect(keys.length).toBeGreaterThan(15)
    for (const k of keys) expect(ZH_CN[k], k).toBeTruthy()
    setLangPref('zh-CN')
    const html = renderToStaticMarkup(createElement(LicensesDialog, { state, onClose() {} }))
    expect(html).toContain('开源许可证')
    expect(html).toContain('7 个软件包')
    expect(html).toContain('内含代码')
  })
})
