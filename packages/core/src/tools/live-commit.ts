import { createHash } from 'node:crypto'
import { runGit } from '../git'
import type { LiveProject } from '../live-types'
import { FRAMEWORK_FILES, frameworkFiles } from './framework-project'
import { publicPath } from './live-project'

// Development workers only see committed blobs. Compare to the fixed commit,
// including ignored or untracked dependencies which "git diff" can miss.
// Read only object names and modes. Never run filters on working tree files.
export async function liveMatchesCommit(cwd: string, project: LiveProject, commit: string) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return false
  const names = [...project.assets.keys()]
  if (!names.length || names.length > (project.stack?.framework ? FRAMEWORK_FILES : 96)) return false
  const blobs = new Map<string, string>()
  // Framework configs and route files can be picked up implicitly. Checking
  // only the still-present files would approve an uncommitted deletion.
  const selected = project.stack?.framework && frameworkFiles(project.stack, publicPath)
  for (let start = 0; start < names.length; start += 16) {
    const args = selected ? ['-rz', commit, '--', '.'] : ['-z', commit, '--', ...names.slice(start, start + 16)]
    const rows = await runGit(cwd, ['--no-replace-objects', '--literal-pathspecs', 'ls-tree', ...args])
    for (const row of rows.split('\0')) {
      const match = /^100(?:755|644) blob ([a-f0-9]+)\t(.+)$/.exec(row)
      if (match && (!selected || selected(match[2]!))) blobs.set(match[2]!, match[1]!)
    }
    if (selected) break
  }
  if (blobs.size !== names.length) return false
  for (const [file, asset] of project.assets) {
    const hash = createHash(commit.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + asset.bytes.length + '\0').update(asset.bytes).digest('hex')
    if (hash !== blobs.get(file)) return false
  }
  return true
}
