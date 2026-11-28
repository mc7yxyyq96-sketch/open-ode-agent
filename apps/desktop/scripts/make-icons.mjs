// BL-090a: regenerate the packaged-app icons from build/icon.svg.
// BL-110: build/icon.svg itself is generated first from the shared Ode Agent mark
// in src/shared/brand-mark.ts (Node strips the TypeScript types). A test fails when it is stale.
//   build/icons/<n>x<n>.png  Linux (AppImage / desktop entry)
//   build/icon.png           512px (macOS / fallback)
//   build/icon.ico           Windows (16–256, PNG entries)
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { pngsToIco } from './lib/icons.mjs'
import { appIconSvg } from '../src/shared/brand-mark.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const build = join(root, 'build')
const linux = [16, 32, 48, 64, 128, 256, 512]
const ico = [16, 24, 32, 48, 64, 128, 256]
writeFileSync(join(build, 'icon.svg'), appIconSvg(512))
const SMALL = 32 // 16–32px use the small variant (full-bleed tile, larger mark)
const sizes = [...new Set([...linux, ...ico])].sort((a, b) => a - b)
const render = (svg, list) => list.length && execFileSync(electronPath, [join(root, 'scripts/render-icon.mjs'), svg, join(build, 'icons'), ...list.map(String), '--no-sandbox'], { stdio: 'inherit' })
const smallSvg = join(mkdtempSync(join(tmpdir(), 'ode-icon-')), 'icon-small.svg')
writeFileSync(smallSvg, appIconSvg(512, { small: true }))
render(join(build, 'icon.svg'), sizes.filter((s) => s > SMALL))
render(smallSvg, sizes.filter((s) => s <= SMALL))
copyFileSync(join(build, 'icons/512x512.png'), join(build, 'icon.png'))
writeFileSync(join(build, 'icon.ico'), pngsToIco(ico.map((size) => ({ size, png: readFileSync(join(build, `icons/${size}x${size}.png`)) }))))
// 24px is only for the .ico; keep build/icons to the standard hicolor sizes
import('node:fs').then(({ rmSync }) => rmSync(join(build, 'icons/24x24.png'), { force: true }))
console.log('icons written to', build)
