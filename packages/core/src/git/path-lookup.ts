import fs from 'node:fs'
import path from 'node:path'

/** First executable named `bin` on PATH (PATHEXT on Windows), or undefined. Runs nothing. */
export function findOnPath(bin: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((e) => e.toLowerCase())] : ['']
  for (const d of dirs) {
    if (!path.isAbsolute(d)) continue // a relative PATH entry would resolve inside the workspace
    for (const e of exts) {
      const p = path.join(d, bin + e)
      try {
        const st = fs.statSync(p)
        if (!st.isFile()) continue
        if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK)
        return p
      } catch {}
    }
  }
  return undefined
}
