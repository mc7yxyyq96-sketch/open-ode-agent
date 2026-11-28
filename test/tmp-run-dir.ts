// BL-208: every `pnpm test` run gets its own temp folder. Tests (and the CLIs/servers they spawn) call
// os.tmpdir(), which follows TMPDIR, so their mkdtemp dirs land in /tmp/ode-test-run-*/ and the whole
// folder is removed when the run ends. Folders left by a run that was killed are swept at the next start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RUN_PREFIX = 'ode-test-run-'
const OWNER_FILE = '.owner.json'

export interface RunOwner {
  pid: number
  startedAt: string
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

/** Run folders under `base` whose owning test run is gone (dead pid, or no owner file and older than `graceMs`). */
export function staleRunDirs(base: string, o: { now?: number; graceMs?: number; alive?: (pid: number) => boolean } = {}): string[] {
  const now = o.now ?? Date.now()
  const grace = o.graceMs ?? 10 * 60_000
  const alive = o.alive ?? pidAlive
  let names: string[] = []
  try {
    names = fs.readdirSync(base)
  } catch {
    return []
  }
  const out: string[] = []
  for (const name of names) {
    if (!name.startsWith(RUN_PREFIX)) continue
    const dir = path.join(base, name)
    let st: fs.Stats
    try {
      st = fs.lstatSync(dir)
    } catch {
      continue
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue
    let owner: RunOwner | undefined
    try {
      owner = JSON.parse(fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8'))
    } catch {}
    if (owner && typeof owner.pid === 'number') {
      if (!alive(owner.pid)) out.push(dir)
    } else if (now - st.mtimeMs > grace) out.push(dir)
  }
  return out
}

function removeDir(dir: string): boolean {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    return true
  } catch {
    // a file a test left read-only: make it writable and try once more
    try {
      chmodTree(dir)
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }
}

function chmodTree(dir: string): void {
  try {
    fs.chmodSync(dir, 0o700)
  } catch {}
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) chmodTree(path.join(dir, e.name))
}

/** Creates this run's folder under `base` (the real temp dir) and sweeps stale ones. */
export function createRunDir(base: string, pid = process.pid): { dir: string; swept: string[] } {
  const swept = staleRunDirs(base).filter(removeDir)
  const dir = fs.mkdtempSync(path.join(base, RUN_PREFIX))
  const owner: RunOwner = { pid, startedAt: new Date().toISOString() }
  fs.writeFileSync(path.join(dir, OWNER_FILE), JSON.stringify(owner))
  return { dir, swept }
}

export function removeRunDir(dir: string): boolean {
  // only ever remove a folder this module made
  if (!path.basename(dir).startsWith(RUN_PREFIX)) return false
  return removeDir(dir)
}

/** vitest globalSetup: runs in the main process before any worker starts, so workers and their children inherit TMPDIR. */
export default function setup(): () => void {
  const prev = process.env.TMPDIR
  const prevHome = process.env.ODE_HOME
  const base = os.tmpdir()
  const { dir } = createRunDir(base)
  process.env.TMPDIR = dir
  process.env.ODE_TEST_RUN_TMP = dir
  // The CLI (and a few defaults in core) take ODE_HOME before the OS home. A test that starts the CLI without one
  // works in the real ~/.agent: several test files did, and every run added their permission decisions to the owner's
  // permissions.jsonl and touched the built-in skills there. Each run gets an empty home inside its own folder; a test
  // that sets its own ODE_HOME, or passes `home`, still decides for itself.
  const agentHome = path.join(dir, 'agent-home')
  fs.mkdirSync(agentHome, { recursive: true })
  process.env.ODE_HOME = agentHome
  return () => {
    if (prev === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = prev
    if (prevHome === undefined) delete process.env.ODE_HOME
    else process.env.ODE_HOME = prevHome
    delete process.env.ODE_TEST_RUN_TMP
    if (process.env.ODE_TEST_KEEP_TMP === '1') {
      console.log(`[tmp] kept test temp folder ${dir}`)
      return
    }
    removeRunDir(dir)
  }
}
