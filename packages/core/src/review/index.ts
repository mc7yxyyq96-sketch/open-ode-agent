import fs from 'node:fs'
import path from 'node:path'
import { checkPaths, gitRoot, GitError, parseNumstat, runGit } from '../git'
import { userText, type Checkpoint, type CheckpointStore, type FileSnapshot } from '../session/checkpoints'
import type { SessionStore } from '../session/store'
import { unifiedDiff } from './linediff'

export * from './linediff'

/**
 * Review panel data (BL-041). Three scopes:
 * - `turn`: what the agent changed while answering one user message (default: the latest one that changed files)
 * - `session`: everything the agent changed in this session (first snapshot of each file vs now)
 * - `tree`: the whole working tree against HEAD (git), including changes the agent didn't make
 * The old side of `turn`/`session` comes from checkpoint blobs, so it works outside git too.
 */

export type ReviewScope = 'turn' | 'session' | 'tree'
export const REVIEW_SCOPES: ReviewScope[] = ['turn', 'session', 'tree']

export interface ReviewFile {
  /** path relative to the session folder (forward slashes; `../x` when outside it) */
  path: string
  kind: 'added' | 'modified' | 'deleted'
  adds?: number
  dels?: number
  binary?: boolean
  /** over the checkpoint size limit: no diff available */
  tooLarge?: boolean
}

export interface ReviewTurn {
  /** stored index of the user message */
  index: number
  prompt: string
  at: string
  files: number
}

export interface ReviewList {
  scope: ReviewScope
  /** the turn shown (turn scope) */
  index?: number
  prompt?: string
  /** turns that changed files, newest first (for the turn picker) */
  turns: ReviewTurn[]
  files: ReviewFile[]
  adds: number
  dels: number
  /** tree scope outside a git repo */
  notRepo?: boolean
}

export interface ReviewDiff {
  path: string
  /** unified diff with the whole file as context (the client folds unchanged runs) */
  diff: string
  binary: boolean
  truncated: boolean
  tooLarge?: boolean
}

export class ReviewError extends Error {
  constructor(
    message: string,
    public code: 'bad-scope' | 'bad-index' | 'not-found' | 'no-checkpoints' = 'bad-scope',
  ) {
    super(message)
  }
}

export interface ReviewInput {
  store: SessionStore
  checkpoints?: CheckpointStore
  sessionId: string
  cwd: string
  scope: ReviewScope
  /** turn scope: stored index of the user message */
  index?: number
}

const MAX_DIFF = 400_000
const FULL = Number.MAX_SAFE_INTEGER
const relTo = (cwd: string, abs: string) => path.relative(cwd, abs).split(path.sep).join('/') || '.'
const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0)

function readNow(abs: string): Buffer | null {
  try {
    const st = fs.statSync(abs)
    return st.isFile() ? fs.readFileSync(abs) : null
  } catch {
    return null
  }
}

function blob(cps: CheckpointStore, h: string | null | undefined): Buffer | null {
  if (!h) return null
  return cps.getBlob(h) ?? null
}

/** the before/after pair of every file for a checkpoint scope: absolute path → [before snapshot, after source] */
function pairs(i: ReviewInput): { files: Map<string, { before: FileSnapshot; after: Buffer | null; tooLarge: boolean }>; cp?: Checkpoint; turns: ReviewTurn[] } {
  if (!i.checkpoints) throw new ReviewError('this session store keeps no checkpoints', 'no-checkpoints')
  const s = i.store.get(i.sessionId)
  if (!s) throw new ReviewError(`Unknown session ${i.sessionId}`, 'not-found')
  const all = i.checkpoints.list(i.sessionId).filter((c) => c.index >= 0 && Object.keys(c.files).length)
  const turns: ReviewTurn[] = all
    .map((c) => ({ index: c.index, prompt: userText(s.messages[c.index]).slice(0, 300), at: c.createdAt, files: Object.keys(c.files).length }))
    .reverse()
  const files = new Map<string, { before: FileSnapshot; after: Buffer | null; tooLarge: boolean }>()
  if (i.scope === 'turn') {
    const cp = i.index === undefined ? all[all.length - 1] : all.find((c) => c.index === i.index)
    if (i.index !== undefined && !cp) throw new ReviewError(`no changes recorded for message ${i.index}`, 'bad-index')
    if (!cp) return { files, turns }
    const latest = cp === all[all.length - 1]
    for (const [p, f] of Object.entries(cp.files)) {
      // older turns show what that turn left behind; the latest shows the file as it is now
      const after = latest || f.after === undefined ? readNow(p) : blob(i.checkpoints, f.after)
      files.set(p, { before: f, after, tooLarge: !!f.tooLarge })
    }
    return { files, cp, turns }
  }
  for (const c of all)
    for (const [p, f] of Object.entries(c.files)) {
      const cur = files.get(p)
      if (!cur) files.set(p, { before: f, after: null, tooLarge: !!f.tooLarge })
      else if (f.tooLarge) cur.tooLarge = true
    }
  for (const v of files.entries()) v[1].after = readNow(v[0])
  return { files, turns }
}

function describe(cwd: string, abs: string, v: { before: FileSnapshot; after: Buffer | null; tooLarge: boolean }, cps: CheckpointStore): ReviewFile | undefined {
  const p = relTo(cwd, abs)
  if (v.tooLarge) return { path: p, kind: v.after ? 'modified' : 'deleted', tooLarge: true }
  const old = blob(cps, v.before.before)
  if (v.before.before === null && !v.after) return undefined // created and removed again
  const kind: ReviewFile['kind'] = v.before.before === null ? 'added' : !v.after ? 'deleted' : 'modified'
  if (old && v.after && old.equals(v.after)) return undefined // back to where it started
  if ((old && isBinary(old)) || (v.after && isBinary(v.after))) return { path: p, kind, binary: true }
  const { adds, dels } = unifiedDiff(old?.toString('utf8') ?? '', v.after?.toString('utf8') ?? '', { context: 0 })
  return { path: p, kind, adds, dels }
}

const byPath = (a: ReviewFile, b: ReviewFile) => a.path.localeCompare(b.path)
const totals = (files: ReviewFile[]) => ({ adds: files.reduce((n, f) => n + (f.adds ?? 0), 0), dels: files.reduce((n, f) => n + (f.dels ?? 0), 0) })

async function hasHead(root: string) {
  return runGit(root, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    () => true,
    () => false,
  )
}

/** Changed files for a scope, with +/− counts. */
export async function reviewList(i: ReviewInput): Promise<ReviewList> {
  if (!REVIEW_SCOPES.includes(i.scope)) throw new ReviewError(`bad scope ${String(i.scope)}`)
  if (i.scope === 'tree') {
    const turns = i.checkpoints && i.store.get(i.sessionId) ? pairs({ ...i, scope: 'session' }).turns : []
    const root = await gitRoot(i.cwd)
    if (!root) return { scope: 'tree', turns, files: [], adds: 0, dels: 0, notRepo: true }
    const head = await hasHead(root)
    const [tracked, names, untracked] = await Promise.all([
      head ? runGit(root, ['diff', 'HEAD', '--numstat', '-z', '-M']) : runGit(root, ['diff', '--cached', '--numstat', '-z']),
      head ? runGit(root, ['diff', 'HEAD', '--name-status', '-z', '-M']) : runGit(root, ['diff', '--cached', '--name-status', '-z']),
      runGit(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    const counts = parseNumstat(tracked)
    const kinds = new Map<string, ReviewFile['kind']>()
    const parts = names.split('\0')
    for (let k = 0; k < parts.length; k++) {
      const st = parts[k]
      if (!st) continue
      if (st[0] === 'R' || st[0] === 'C') {
        kinds.set(parts[k + 2] ?? '', 'added')
        k += 2
      } else {
        kinds.set(parts[k + 1] ?? '', st[0] === 'A' ? 'added' : st[0] === 'D' ? 'deleted' : 'modified')
        k += 1
      }
    }
    const files: ReviewFile[] = []
    for (const [p, kind] of kinds) {
      const c = counts.get(p)
      files.push({ path: relTo(i.cwd, path.join(root, p)), kind, ...(c?.binary ? { binary: true } : { adds: c?.adds, dels: c?.dels }) })
    }
    for (const p of untracked.split('\0').filter(Boolean).slice(0, 2000)) {
      const buf = readNow(path.join(root, p))
      const f: ReviewFile = { path: relTo(i.cwd, path.join(root, p)), kind: 'added' }
      if (buf && isBinary(buf)) f.binary = true
      else if (buf && buf.length < 2_000_000) (f.adds = buf.toString('utf8').split('\n').length - (buf.toString('utf8').endsWith('\n') ? 1 : 0)), (f.dels = 0)
      files.push(f)
    }
    files.sort(byPath)
    return { scope: 'tree', turns, files, ...totals(files) }
  }
  const { files: m, cp, turns } = pairs(i)
  const files = [...m].flatMap(([abs, v]) => describe(i.cwd, abs, v, i.checkpoints!) ?? []).sort(byPath)
  const s = i.store.get(i.sessionId)!
  return {
    scope: i.scope,
    ...(cp ? { index: cp.index, prompt: userText(s.messages[cp.index]).slice(0, 300) } : {}),
    turns,
    files,
    ...totals(files),
  }
}

/** Unified diff (whole file as context) of one file in a scope. Only files that are part of the scope can be read. */
export async function reviewDiff(i: ReviewInput & { path: string }): Promise<ReviewDiff> {
  if (!REVIEW_SCOPES.includes(i.scope)) throw new ReviewError(`bad scope ${String(i.scope)}`)
  if (typeof i.path !== 'string' || !i.path || i.path.includes('\0')) throw new ReviewError('path is required')
  const abs = path.resolve(i.cwd, i.path)
  const clip = (diff: string, extra: Partial<ReviewDiff> = {}): ReviewDiff => ({
    path: relTo(i.cwd, abs),
    diff: diff.length > MAX_DIFF ? diff.slice(0, MAX_DIFF) : diff,
    truncated: diff.length > MAX_DIFF,
    binary: false,
    ...extra,
  })
  if (i.scope === 'tree') {
    const root = await gitRoot(i.cwd)
    if (!root) throw new GitError(`not a git repository: ${i.cwd}`, 'not-a-repo')
    const [p] = checkPaths(root, [path.relative(root, abs)])
    const full = `-U${1_000_000}`
    const head = await hasHead(root)
    const tracked = head
      ? await runGit(root, ['cat-file', '-e', `HEAD:${p}`]).then(
          () => true,
          () => false,
        )
      : false
    const inIndex = (await runGit(root, ['ls-files', '--', p!])).trim() !== ''
    let out: string
    if (tracked) out = await runGit(root, ['diff', 'HEAD', '--no-ext-diff', full, '--', p!])
    else if (inIndex && !fs.existsSync(abs)) out = await runGit(root, ['diff', '--cached', '--no-ext-diff', full, '--', p!])
    else out = await runGit(root, ['diff', '--no-ext-diff', '--no-index', full, '--', '/dev/null', p!], { ok: [1] })
    return clip(out, { binary: /^Binary files .* differ$/m.test(out) })
  }
  const { files } = pairs(i)
  const v = files.get(abs)
  if (!v) throw new ReviewError(`${i.path} was not changed in this ${i.scope}`, 'not-found')
  if (v.tooLarge) return clip('', { tooLarge: true })
  const old = blob(i.checkpoints!, v.before.before)
  if ((old && isBinary(old)) || (v.after && isBinary(v.after))) return clip('', { binary: true })
  return clip(unifiedDiff(old?.toString('utf8') ?? '', v.after?.toString('utf8') ?? '', { context: FULL }).diff)
}
