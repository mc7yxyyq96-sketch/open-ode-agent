/**
 * Adopt a reviewed generation: install the harness repo at one commit as a new version of the `ode-harness` plugin,
 * through the normal plugin installer (content digest pinned, hooks untrusted). New chats pick it up; running chats and
 * the app itself are not touched. Every adoption remembers what was installed before, so `revertHarness` switches back
 * in one step (to the previous commit, or uninstalls the plugin when there was none).
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { installPlugin, listPlugins, removePlugin } from '../plugins'
import { SelfImproveError } from '../selfimprove/common'
import { EVOLVE_BRANCH, evolveDir, evolveStateDir, git, HARNESS_PLUGIN } from './repo'

export interface Adoption {
  at: string
  commit: string
  version?: string
  /** what was installed before (undefined commit = the plugin was not installed) */
  previous?: { commit?: string; version?: string }
}

const fileOf = (home: string) => path.join(evolveStateDir(home), 'adoptions.json')

export function readAdoptions(home: string): Adoption[] {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(home), 'utf8'))
    return Array.isArray(j) ? j : []
  } catch {
    return []
  }
}
function writeAdoptions(home: string, a: Adoption[]) {
  fs.mkdirSync(evolveStateDir(home), { recursive: true })
  fs.writeFileSync(fileOf(home), `${JSON.stringify(a, null, 2)}\n`, { mode: 0o600 })
}

export function installedHarness(home: string): { commit?: string; version?: string; enabled: boolean } | undefined {
  const p = listPlugins(home).find((x) => x.name === HARNESS_PLUGIN)
  return p ? { ...(p.commit ? { commit: p.commit } : {}), ...(p.version ? { version: p.version } : {}), enabled: p.status === 'enabled' } : undefined
}

async function installAt(home: string, commit: string) {
  return installPlugin({ home, source: pathToFileURL(evolveDir(home)).href, ref: commit, force: true })
}

/** install `commit` (default: the tip of evolve/main) as the harness plugin; only the user calls this */
export async function adoptHarness(home: string, o: { commit?: string; now?: Date } = {}): Promise<Adoption> {
  const repo = evolveDir(home)
  if (!fs.existsSync(path.join(repo, '.git'))) throw new SelfImproveError('Nothing has evolved yet.', 'not-found')
  const commit = o.commit ?? (await git(repo, ['rev-parse', EVOLVE_BRANCH]))
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new SelfImproveError('Give a commit id.', 'bad-input')
  const full = await git(repo, ['rev-parse', '--verify', `${commit}^{commit}`]).catch(() => {
    throw new SelfImproveError(`No generation ${commit}.`, 'not-found')
  })
  await git(repo, ['merge-base', '--is-ancestor', full, EVOLVE_BRANCH]).catch(() => {
    throw new SelfImproveError(`${commit} is not an accepted generation (not on evolve/main).`, 'bad-input')
  })
  const before = installedHarness(home)
  const rec = await installAt(home, full)
  const a: Adoption = { at: (o.now ?? new Date()).toISOString(), commit: full, ...(rec.version ? { version: rec.version } : {}), previous: before ? { ...(before.commit ? { commit: before.commit } : {}), ...(before.version ? { version: before.version } : {}) } : undefined }
  writeAdoptions(home, [...readAdoptions(home), a])
  return a
}

/** switch back to what was installed before the last adoption */
export async function revertHarness(home: string): Promise<{ restored?: string; removed: boolean }> {
  const list = readAdoptions(home)
  const last = list.at(-1)
  if (!last) throw new SelfImproveError('No adopted harness to switch back from.', 'state')
  let out: { restored?: string; removed: boolean }
  if (last.previous?.commit) {
    await installAt(home, last.previous.commit)
    out = { restored: last.previous.commit, removed: false }
  } else {
    if (installedHarness(home)) removePlugin(HARNESS_PLUGIN, home)
    out = { removed: true }
  }
  writeAdoptions(home, list.slice(0, -1))
  return out
}
