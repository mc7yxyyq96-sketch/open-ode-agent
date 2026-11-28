import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_OUTPUT_CHARS, truncate } from './types'

export const MAX_SPILL_FILES = 40
const MAX_SPILL_AGE_MS = 24 * 60 * 60 * 1000

export function toolOutputSpillDir(): string {
  return path.join(os.tmpdir(), 'agent-tool-outputs')
}

function pruneSpillDir(dir: string, maxFiles = MAX_SPILL_FILES, now = Date.now()): void {
  let entries: Array<{ file: string; mtimeMs: number }> = []
  try {
    entries = fs
      .readdirSync(dir)
      .map((name) => {
        const file = path.join(dir, name)
        try {
          const st = fs.lstatSync(file)
          if (!st.isFile() || st.isSymbolicLink()) return undefined
          return { file, mtimeMs: st.mtimeMs }
        } catch {
          return undefined
        }
      })
      .filter((x): x is { file: string; mtimeMs: number } => x !== undefined)
  } catch {
    return
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    if (i >= maxFiles || now - e.mtimeMs > MAX_SPILL_AGE_MS) {
      try {
        fs.unlinkSync(e.file)
      } catch {}
    }
  }
}

/**
 * Truncate large tool output for context safety while saving the full text to a private `0o600` file
 * so the agent can inspect the rest via `Read` (offset/limit) or `Grep` instead of losing middle/tail logs.
 */
export function truncateWithSpill(s: string, max = MAX_OUTPUT_CHARS, prefix = 'bash', dir = toolOutputSpillDir()): string {
  if (s.length <= max) return s
  const short = truncate(s, max)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const safePrefix = prefix.replace(/[^\w.-]/g, '_').slice(0, 24) || 'tool'
    const file = path.join(dir, `${safePrefix}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.log`)
    fs.writeFileSync(file, s, { mode: 0o600 })
    pruneSpillDir(dir)
    return `${short}\n[Full output (${s.length} chars) saved to ${file} — use Read with offset/limit or Grep to inspect]`
  } catch {
    return short
  }
}
