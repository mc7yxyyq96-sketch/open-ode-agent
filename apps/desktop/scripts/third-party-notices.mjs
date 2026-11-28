#!/usr/bin/env node
// BL-203e: writes build/third-party/THIRD_PARTY_NOTICES.txt + third-party-licenses.json; electron-builder copies them
// into resources/ (extraResources in electron-builder.config.mjs). Every dist:* script runs this before packaging.
// Fails (exit 1) when a required dependency can't be found.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectThirdParty, noticesJson, noticesText, NOTICES_DIR, NOTICES_JSON, NOTICES_TXT } from './lib/third-party.mjs'

const appDir = join(import.meta.dirname, '..')
const version = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version
const { packages, missing } = collectThirdParty(appDir)
if (missing.length) {
  console.error(`third-party notices: could not find ${missing.join(', ')} (run pnpm install)`)
  process.exit(1)
}
const dir = join(appDir, NOTICES_DIR)
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, NOTICES_TXT), noticesText(packages, { version }))
writeFileSync(join(dir, NOTICES_JSON), JSON.stringify(noticesJson(packages, { version })) + '\n')
const noText = packages.filter((p) => !p.licenseText).length
console.log(`third-party notices: ${packages.length} packages → ${NOTICES_DIR}/${NOTICES_TXT} (+ ${NOTICES_JSON})${noText ? `; ${noText} without a license file (id only)` : ''}`)
