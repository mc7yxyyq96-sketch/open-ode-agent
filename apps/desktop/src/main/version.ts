// BL-203f: Electron wiring for app-version.ts (memoized; read once at startup).
import { app } from 'electron'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveAppVersion, type AppVersion } from './app-version'

let cached: AppVersion | undefined

export function appVersionInfo(): AppVersion {
  if (cached) return cached
  let here: string | undefined
  try {
    here = dirname(fileURLToPath(import.meta.url))
  } catch {}
  cached = resolveAppVersion({ packaged: app.isPackaged, reported: app.getVersion(), electron: process.versions.electron, from: [app.getAppPath(), ...(here ? [here] : [])] })
  return cached
}

/** Ode Agent's own version (never Electron's in dev runs). */
export const appVersion = (): string => appVersionInfo().version
