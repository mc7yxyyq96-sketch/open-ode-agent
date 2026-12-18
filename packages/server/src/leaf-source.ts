import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { WORKTREE_DIR, type LiveSource, type SessionStore } from '@ode/core'
import type { LiveSession } from './live-session'
import { checkStore } from './split-check-store'
import { splitSources } from './split-retry-source'
import { retryStore } from './split-retry-store'

const execute = promisify(execFile)
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const branchName = /^agent\/split-[a-z0-9-]{1,42}$/

// The identifiers supplied by the renderer only select trusted receipts. No
// caller controls the revision, checkout, Git options, or a filesystem path.
export type Leaf = {
  key: string
  revision: string
  cwd: string
  names?: () => Promise<Iterable<string>>
  read?: (file: string) => Promise<Buffer>
}

function reader(cwd: string, signal: AbortSignal) {
  return async (args: string[], maxBuffer = 256 * 1024) => {
    const { stdout } = await execute('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
      cwd, signal, timeout: 5000, encoding: 'buffer', windowsHide: true, maxBuffer,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' },
    })
    return stdout
  }
}
type Reader = ReturnType<typeof reader>

// Load an immutable snapshot directly from the object database. Neither a
// checkout, smudge filter, project hook nor the main working files are needed.
// Running ls-tree from cwd constrains both discovery and reads to a subproject.
function committed(git: Reader, cwd: string, revision: string, key: string): Leaf {
  async function tree() {
    const data = await git(['ls-tree', '-rzl', revision, '--', '.'], 8 * 1024 * 1024)
    const map = new Map<string, string>()
    for (const line of data.toString().split('\0')) {
      const row = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([^\uFFFD]+)$/.exec(line)
      if (!row || !sha.test(row[1]) || Number(row[2]) > 1024 * 1024) continue
      if (map.has(row[3])) throw new Error('Ambiguous path')
      map.set(row[3], row[1])
    }
    return map
  }
  let files: ReturnType<typeof tree> | undefined
  const index = () => files ??= tree()
  return {
    cwd, key, revision,
    names: async () => (await index()).keys(),
    async read(file) {
      const id = (await index()).get(file)
      if (!id) throw new Error('Unavailable blob')
      return git(['cat-file', 'blob', id], 1024 * 1024)
    },
  }
}

// Do not trust the path in a task event. Check both the repository's live
// worktree registry and its physical location under the managed directory.
async function working(git: Reader, branch: string, assigned: string): Promise<Leaf | undefined> {
  const [rows, prefix] = await Promise.all([git(['worktree', 'list', '--porcelain', '-z']), git(['rev-parse', '--show-prefix'])])
  const records = rows.toString().split('\0\0').map(row => row.split('\0'))
  const root = records[0]?.[0]
  if (!root?.startsWith('worktree ')) return
  const base = await realpath(root.slice(9))
  const folder = path.join(base, WORKTREE_DIR, branch.slice('agent/'.length))
  if (assigned !== folder || await realpath(folder) !== folder || !records.some(row =>
    row[0] === 'worktree ' + folder.split(path.sep).join('/') && row.includes('branch refs/heads/' + branch))) return
  const sub = prefix.toString().replace(/\n$/, '')
  const cwd = path.resolve(folder, sub)
  if (!(cwd === folder || cwd.startsWith(folder + path.sep)) || await realpath(cwd) !== cwd) return
  return { cwd, revision: 'working', key: folder }
}

export function leafSources(store: SessionStore) {
  const checks = checkStore(store)
  const retries = retryStore(store)
  return async function resolve(l: LiveSession, ref: LiveSource, signal: AbortSignal): Promise<Leaf | undefined> {
    const history = store.get(l.id)
    if (!history || history.meta.cwd !== l.cwd || history.meta.archivedAt || history.meta.parentId) return
    const git = reader(l.cwd, signal)
    if ('checkId' in ref) {
      const row = checks.list(l.id).find(r => r.check.id === ref.checkId)
      if (!row || row.check.sessionId !== l.id || row.source !== splitSources(history, row.check.toolCallId).get(row.check.toolCallId)?.fingerprint) return
      const { candidate, status } = row.check
      if (!candidate || !sha.test(candidate) || status === 'stale' || status === 'stopped') return
      return committed(git, l.cwd, candidate, row.source + ':' + candidate)
    }

    const { toolCallId, taskId } = ref
    const source = splitSources(history, toolCallId).get(toolCallId)
    const original = source?.tasks.get(taskId)
    const retry = original && retries.list(l.id, toolCallId).find(r => r.taskId === taskId && r.source === source?.fingerprint)
    // During an unfinished turn there may not be a paired tool result yet.
    // Only consult the kernel events of the active turn, never a stale buffer.
    const event = !source && l.busy && l.buffer.findLast(e =>
      e.type === 'split.task' && e.toolCallId === toolCallId && e.task.id === taskId)
    const task = retry ? retry.task : event && event.type === 'split.task' ? event.task : original
    if (!task?.branch || !branchName.test(task.branch)) return
    if ('status' in task && task.status === 'running' && task.path) return working(git, task.branch, task.path)
    if (!task.headSha || !sha.test(task.headSha)) return
    const head = (await git(['show-ref', '--verify', '--hash', 'refs/heads/' + task.branch])).toString().trim()
    if (head !== task.headSha) return
    return committed(git, l.cwd, head, task.branch + ':' + head)
  }
}

export function leafAccess(parent: string, target: string, allow: (absolute: string) => boolean) {
  if (parent === target) return allow
  return (file: string) => {
    const relative = path.relative(target, file)
    return !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative) &&
      allow(path.join(parent, relative)) && allow(file)
  }
}
