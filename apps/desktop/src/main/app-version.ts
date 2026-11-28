// BL-203f: the version Ode Agent reports about itself. Packaged builds read it from app.asar/package.json through
// app.getVersion(). Dev and screenshot runs start Electron on out/main/index.js; Electron then finds no package.json
// next to the script and reports its own version (e.g. 45.1.0). There we walk up from the script folder to
// apps/desktop/package.json instead. Pure (fs injected) so it is unit-tested without Electron.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const DESKTOP_PACKAGE = '@ode/desktop'

export type VersionSource = 'app' | 'package.json' | 'electron'
export type AppVersion = { version: string; source: VersionSource; packaged: boolean }

export type VersionInput = {
  packaged: boolean
  /** app.getVersion() */
  reported: string
  /** process.versions.electron */
  electron: string
  /** folders to start the walk from (app.getAppPath(), the main bundle's folder) */
  from: string[]
  read?: (file: string) => string | null
  /** how many parent folders to look at above each start folder */
  depth?: number
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** The version of the nearest @ode/desktop package.json at or above one of the start folders. */
export function findDesktopVersion(from: string[], read: (file: string) => string | null = readText, depth = 4): string | undefined {
  const seen = new Set<string>()
  for (const start of from) {
    let dir = start
    for (let i = 0; i <= depth && dir && !seen.has(dir); i++) {
      seen.add(dir)
      const text = read(join(dir, 'package.json'))
      if (text) {
        try {
          const pkg = JSON.parse(text) as { name?: unknown; version?: unknown }
          if (pkg?.name === DESKTOP_PACKAGE && typeof pkg.version === 'string' && SEMVER.test(pkg.version)) return pkg.version
        } catch {
          /* not JSON: keep walking */
        }
      }
      const up = dirname(dir)
      if (up === dir) break
      dir = up
    }
  }
  return undefined
}

export function resolveAppVersion(i: VersionInput): AppVersion {
  // packaged: app.asar's package.json is the truth; dev with `electron .` in apps/desktop also gets it right
  if (i.packaged || (i.reported && i.reported !== i.electron)) return { version: i.reported, source: 'app', packaged: i.packaged }
  const found = findDesktopVersion(i.from, i.read ?? readText, i.depth ?? 4)
  if (found) return { version: found, source: 'package.json', packaged: false }
  return { version: i.reported || i.electron, source: 'electron', packaged: false }
}

