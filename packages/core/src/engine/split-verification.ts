import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { GitError, runGit } from '../git'
import { createWorktree, type WorktreeInfo } from '../git/worktree'
import { capSplitDiff } from './split'
import type { SplitMergeResult } from './split-merge'

interface CheckoutContext {
  worktree: WorktreeInfo
  branches: string[]
  attempt: number
  candidate: string
  signal?: AbortSignal
  files: string[]
  diff?: string
}

export interface SplitVerificationContext extends CheckoutContext {
  /** Re-check after waiting for authorization, immediately before starting the process. */
  assertClean(): Promise<void>
}

export interface SplitRepairContext extends CheckoutContext {
  kind: 'conflict' | 'tests'
  branch: string
  relatedBranches: string[]
  output: string
}

export interface SplitVerifyProgress {
  phase: 'preparing' | 'conflict' | 'repairing' | 'testing' | 'retesting'
  branch?: string
  files?: string[]
  diff?: string
  attempt: number
  output?: string
  exitCode?: number | null
  candidate?: string
}

export interface SplitVerificationOptions {
  /** Pinned by the server when a downstream task inherited another author's work. */
  expectedTips?: Record<string, string>
  expectedBase?: string
  signal?: AbortSignal
  /** Trusted process runner. A model report is never passed to this callback as a verdict. */
  run(ctx: SplitVerificationContext): Promise<{ exitCode: number | null; output: string }>
  /** Optional second gate on the original candidate after the disposable test
   * checkout is gone. Preserve the process exit code even when inspection fails. */
  inspect?(ctx: SplitVerificationContext): Promise<{ passed: boolean; output: string; repairable: boolean }>
  repair?(ctx: SplitRepairContext): Promise<void>
  progress?(event: SplitVerifyProgress): void
  maxRepairs?: number
  message?: string
}

declare const verified: unique symbol
/** Process-local capability. Serializing or copying it does not give a client merge authority. */
export interface SplitMergeProof { readonly [verified]: true }

export interface SplitVerificationResult {
  status: 'passed' | 'failed' | 'conflict' | 'stopped' | 'error'
  proof?: SplitMergeProof
  candidate?: string
  base: string
  into: string
  tips: Record<string, string>
  branch?: string
  files: string[]
  diff?: string
  output: string
  exitCode: number | null
  repairs: number
  recoveryPath?: string
  error?: string
}

interface Target {
  root: string
  into: string
  base: string
  tips: Record<string, string>
}

interface Receipt extends Target {
  candidate: string
  results: SplitMergeResult[]
}
const receipts = new WeakMap<SplitMergeProof, Receipt>()
const applying = new Set<string>()
const stale = () => new GitError('The verified checkout or branch tips changed. Verify again.', 'verification-stale')
const names = (output: string) => output.split('\0').filter(Boolean)
const git = async (cwd: string, ...args: string[]) => (await runGit(cwd, ['--no-replace-objects', ...args])).trimEnd()
const head = (cwd: string) => git(cwd, 'rev-parse', '--verify', 'HEAD')
const branchRef = (cwd: string) => git(cwd, 'symbolic-ref', '--quiet', 'HEAD').catch(() => '')

export function validSplitBranch(branch: string) {
  return typeof branch === 'string' && branch.length <= 128 && /^agent\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(branch)
    && !branch.includes('..') && !branch.endsWith('.') && !branch.endsWith('.lock')
}

async function pin(cwd: string, branches: string[]): Promise<Target> {
  if (branches.length < 1 || branches.length > 6 || new Set(branches).size !== branches.length || !branches.every(validSplitBranch))
    throw new GitError('Select between one and six distinct Split branches.', 'bad-path')
  const root = await realpath(await git(cwd, 'rev-parse', '--show-toplevel'))
  const [ref, base, dir, dirty] = await Promise.all([
    branchRef(root), head(root), git(root, 'rev-parse', '--absolute-git-dir'),
    git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=no'),
  ])
  if (!ref.startsWith('refs/heads/') || branches.includes(ref.slice(11)) || dirty ||
      ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some(f => existsSync(path.join(dir, f))))
    throw new GitError('A clean target branch with no pending Git operation is required.', 'dirty-target')
  const tips: Record<string, string> = {}
  for (const name of branches) {
    const tip = await git(root, 'show-ref', '--verify', '--hash', 'refs/heads/' + name).catch(() => '')
    if (!tip) throw new GitError('Branch not found: ' + name, 'not-found')
    tips[name] = tip
  }
  return { root, base, into: ref.slice(11), tips }
}

async function recheck(target: Target) {
  const current = await pin(target.root, Object.keys(target.tips))
  if (current.base !== target.base || current.into !== target.into || Object.keys(target.tips).some(b => current.tips[b] !== target.tips[b]))
    throw stale()
}

/** Claim once and refuse proofs from another checkout, order, branch, version or process. */
export async function applyVerifiedSplit(cwd: string, selection: string[], proof?: SplitMergeProof): Promise<SplitMergeResult[]> {
  const branches = [...selection]
  const receipt = proof && receipts.get(proof)
  if (!receipt) {
    await pin(cwd, branches)
    throw new GitError('Verify these exact branches before merging.', 'verification-required')
  }
  const { root, candidate, results } = receipt
  if (applying.has(root)) throw new GitError('A verified merge is already in progress.', 'busy')
  applying.add(root)
  try {
    if (await realpath(await git(cwd, 'rev-parse', '--show-toplevel')) !== root ||
        results.length !== branches.length || results.some((r, i) => r.branch !== branches[i])) throw stale()
    await recheck(receipt)
    receipts.delete(proof!)
    await runGit(root, ['--no-replace-objects', 'merge', '--ff-only', '--no-overwrite-ignore', '--no-edit', '-q', candidate], { timeoutMs: 120_000 })
    if (await head(root) !== candidate) throw stale()
    return results
  } finally {
    applying.delete(root)
  }
}

/** Repairs must not rewrite the acceptance suite, configuration or build scripts. */
export function isSplitRepairSource(file: string) {
  if (!file || /[\\:\0\r\n]/.test(file)) return false
  const parts = file.toLowerCase().split('/')
  if (parts.some(p => !p || p.startsWith('.') || /^(?:__.*__|ci|bin|tools?|scripts?|build|dist|out|node_modules|vendor|coverage|fixtures?|mocks?|e2e|benchmarks?)$/.test(p))) return false
  const name = parts.at(-1)!
  if (parts.some(p => /^(?:test|spec)|(?:^|[._-])(?:tests?|specs?|config|setup|fixtures?|e2e|mocks?|checks?|coverage|bench|snapshots?)(?:$|[._-])|(?:test|spec)s?\./.test(p))) return false
  if (/^(?:vite|jest|vitest|playwright|cypress|webpack|eslint|babel|rollup|karma|gulpfile|gruntfile|taskfile|makefile|noxfile|conftest|meson|build|setup|gradle|dockerfile)([.-]|$)/.test(name)) return false
  return /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|css|less|s[ac]ss|py|pyi|rs|go|java|kts?|scala|swift|dart|m|mm|[ch](?:pp|xx|c)?|cs|fs|rb|php|lua|exs?|r|sql|txt)$/.test(name)
}

const identity = ['-c', 'user.name=Open Ode Agent', '-c', 'user.email=agent@local']
const workspace = (root: string, kind: 'check' | 'verify', base: string) =>
  createWorktree(root, { name: 'split-' + kind + '-' + randomUUID().replace(/-/g, '').slice(0, 12), base })

async function checkCheckout(wt: WorktreeInfo, sha: string, clean: 'all' | 'tracked' | 'no' = 'no') {
  const [ref, current, root, status] = await Promise.all([
    branchRef(wt.path), head(wt.path), git(wt.path, 'rev-parse', '--show-toplevel'),
    clean === 'no' ? '' : git(wt.path, 'status', '--porcelain=v1', '-z', '--untracked-files=' + (clean === 'all' ? 'all' : 'no')),
  ])
  if (ref !== 'refs/heads/' + wt.branch || current !== sha || await realpath(root) !== await realpath(wt.path)) throw stale()
  if (status) throw new GitError('The isolated checkout changed during verification.', 'dirty')
}

/** Remove only our own unchanged ref and checkout. Test output can be untracked. */
async function cleanup(wt: WorktreeInfo, sha: string, test = false) {
  await checkCheckout(wt, sha, 'tracked')
  await runGit(wt.root, ['worktree', 'remove', ...(test ? ['--force'] : []), wt.path], { timeoutMs: 120_000 })
  await unlink(wt.path + '.json').catch(() => {})
  await runGit(wt.root, ['update-ref', '-d', 'refs/heads/' + wt.branch, sha])
}

async function changes(cwd: string, base: string, target: string) {
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames']
  const [files, patch] = await Promise.all([
    runGit(cwd, [...flags, '--name-only', '-z', base, target, '--']),
    runGit(cwd, [...flags, '--no-color', base, target, '--']),
  ])
  return { files: names(files), diff: capSplitDiff(patch) }
}

async function commit(wt: WorktreeInfo, current: string, message: string, merging?: string) {
  await checkCheckout(wt, current)
  const tree = await git(wt.path, 'write-tree')
  if (merging && await git(wt.path, 'rev-parse', '--verify', 'MERGE_HEAD') !== merging) throw stale()
  await runGit(wt.path, [...identity, 'commit', '-q', '-m', message], { timeoutMs: 120_000 })
  const sha = await head(wt.path)
  const snapshot = await git(wt.path, 'show', '-s', '--format=%T %P', sha)
  if (snapshot !== [tree, current, ...(merging ? [merging] : [])].join(' ')) throw stale()
  await checkCheckout(wt, sha, 'all')
  return sha
}

async function indexSnapshot(cwd: string, skip: Set<string>) {
  return names(await runGit(cwd, ['ls-files', '--stage', '-z']))
    .filter(row => !skip.has(row.slice(row.indexOf('\t') + 1))).join('\0')
}

// Delete/modify and binary conflicts need not contain marker lines. In particular
// a no-op write followed by git add would silently pick whichever side Git left.
async function conflictContent(dir: string, file: string) {
  const location = path.join(dir, file)
  const st = await lstat(location)
  if (!st.isFile() || st.size > 2_000_000 || await realpath(location) !== location)
    throw new GitError('This conflict requires manual review.', 'conflicts', [file])
  const bytes = await readFile(location)
  if (bytes.includes(0)) throw new GitError('Binary conflict requires manual review.', 'conflicts', [file])
  return createHash('sha256').update(bytes).digest('hex')
}

/** Snapshot unrelated paths, including clean auto-merges already staged in the index.
 * git add alone marks a conflict resolved even when its marker lines are still present. */
async function repairFiles(ctx: SplitRepairContext, repair: NonNullable<SplitVerificationOptions['repair']>) {
  const { worktree: wt, kind, candidate, files, signal } = ctx
  const allowed = new Set(files.filter(isSplitRepairSource))
  if (!allowed.size || (kind === 'conflict' && files.some(f => !allowed.has(f))))
    throw new GitError('The proposed repair needs manual review of tests, tooling or unsupported files.', 'bad-path')
  const before = await indexSnapshot(wt.path, allowed)
  const contents = new Map<string, string>()
  if (kind === 'conflict') for (const file of files) contents.set(file, await conflictContent(wt.path, file))
  await repair({ ...ctx, worktree: structuredClone(wt), files: [...files] })
  signal?.throwIfAborted()
  await checkCheckout(wt, candidate)
  if (kind === 'conflict') {
    const unresolved = names(await runGit(wt.path, ['diff', '--diff-filter=U', '--name-only', '-z']))
    for (const file of unresolved) {
      if (!contents.has(file) || await conflictContent(wt.path, file) === contents.get(file))
        throw new GitError('The repair left a conflict untouched.', 'conflicts', [file])
    }
  }
  await git(wt.path, 'add', '-A')
  if (before !== await indexSnapshot(wt.path, allowed)) throw new GitError('The repair touched files outside its assigned sources.', 'bad-path')
  const changed = names(await runGit(wt.path, ['diff', '--cached', '--no-renames', '--name-only', '-z', 'HEAD', '--']))
  if (kind === 'tests' && changed.length === 0) throw new GitError('The repair produced no source changes.', 'nothing-staged')
  const unresolved = names(await runGit(wt.path, ['--literal-pathspecs', 'grep', '--cached', '-I', '-l', '-z', '-E',
    '^(<{7,}|={7,}|>{7,}|[|]{7,})([[:space:]]|$)', '--', ...allowed], { ok: [1] }))
  if (unresolved.length) throw new GitError('The repair left conflict markers.', 'conflicts', unresolved)
}

/** The command always runs on a newly checked out commit. Failed test artifacts
 * cannot influence the repair agent, nor can they turn a subsequent run green. */
async function testCandidate(t: Target, r: SplitVerificationResult, opts: SplitVerificationOptions, attempt: number) {
  const candidate = r.candidate!
  const wt = await workspace(t.root, 'check', candidate)
  const { signal } = opts
  const assertClean = async () => {
    signal?.throwIfAborted()
    await checkCheckout(wt, candidate, 'all')
    await recheck(t)
  }
  try {
    await assertClean()
    const test = await opts.run({
      worktree: structuredClone(wt), branches: Object.keys(t.tips), attempt, candidate, signal,
      files: [...r.files], diff: r.diff, assertClean,
    })
    signal?.throwIfAborted()
    await checkCheckout(wt, candidate, 'tracked')
    r.exitCode = test.exitCode
    r.output = test.output
  } finally {
    try {
      await cleanup(wt, candidate, true)
    } catch (e) {
      r.recoveryPath = wt.path
      throw e
    }
  }
}

async function pendingMerge(wt: WorktreeInfo) {
  const [index, diff, untracked] = await Promise.all([
    git(wt.path, 'ls-files', '--stage', '-z'),
    git(wt.path, 'diff', '--no-ext-diff', '--no-textconv', '--binary'),
    git(wt.path, 'ls-files', '--others', '--exclude-standard', '-z'),
  ])
  return JSON.stringify([index, diff, untracked])
}

export async function verifySplitCandidate(cwd: string, selection: string[], opts: SplitVerificationOptions): Promise<SplitVerificationResult> {
  const r: SplitVerificationResult = {
    status: 'error', base: '', into: '', tips: {}, files: [], exitCode: null, output: '', repairs: 0,
  }
  const branches = [...selection]
  const results: SplitMergeResult[] = []
  const paths = new Map<string, string[]>()
  const { signal, repair } = opts
  const limit = repair ? Math.max(0, Math.min(2, Math.trunc(opts.maxRepairs ?? 1))) : 0
  let wt: WorktreeInfo | undefined
  let pending: string | undefined
  let repaired = false
  let current = ''
  const announce = (event: SplitVerifyProgress) => {
    signal?.throwIfAborted()
    opts.progress?.(structuredClone(event))
    signal?.throwIfAborted()
  }
  const fix = async (ctx: SplitRepairContext) => {
    r.repairs++
    announce({ phase: 'repairing', attempt: ctx.attempt, branch: ctx.branch, files: ctx.files,
      diff: ctx.diff, output: ctx.output, exitCode: r.exitCode, candidate: current })
    await repairFiles(ctx, repair!)
  }

  try {
    announce({ phase: 'preparing', attempt: 0 })
    const target = await pin(cwd, branches)
    if ((opts.expectedBase !== undefined && target.base !== opts.expectedBase) ||
        Object.entries(opts.expectedTips ?? {}).some(([branch, sha]) => target.tips[branch] !== sha)) throw stale()
    r.base = current = target.base
    r.tips = { ...target.tips }
    r.into = target.into
    wt = await workspace(target.root, 'verify', current)
    await checkCheckout(wt, current, 'all')
    for (const branch of branches) {
      r.branch = branch
      const tip = target.tips[branch]!
      const commits = Number(await git(wt.path, 'rev-list', '--count', current + '..' + tip))
      if (!commits) throw new GitError('The target already contains ' + branch, 'nothing-to-merge')
      paths.set(branch, names(await runGit(wt.path, ['diff', '--no-renames', '--name-only', '-z', target.base + '...' + tip, '--'])))
      signal?.throwIfAborted()
      await runGit(wt.path, ['--no-replace-objects', ...identity, '-c', 'rerere.enabled=false', 'merge',
        '--no-ff', '--no-commit', '--no-edit', '--no-overwrite-ignore', tip], { ok: [1], timeoutMs: 120_000 })
      const conflicts = names(await runGit(wt.path, ['diff', '--diff-filter=U', '--name-only', '-z']))
      if (conflicts.length) {
        pending = await pendingMerge(wt)
        const relatedBranches = [...paths.keys()].filter(name => name === branch || paths.get(name)!.some(f => conflicts.includes(f)))
        r.status = 'conflict'
        r.files = conflicts
        r.diff = capSplitDiff(await runGit(wt.path, ['diff', '--no-ext-diff', '--no-textconv', '--cc']))
        r.output = 'Resolve the conflicting files on the isolated candidate before testing.'
        announce({ phase: 'conflict', branch, files: conflicts, diff: r.diff, attempt: r.repairs, output: r.output })
        if (!repair || !(r.repairs < limit)) return r
        await fix({ kind: 'conflict', branch, files: conflicts, branches: [...branches], relatedBranches, output: r.output,
          diff: r.diff, worktree: wt, candidate: current, attempt: r.repairs + 1, signal })
        repaired = true
      }
      signal?.throwIfAborted()
      const previous = current
      const message = opts.message?.trim() || 'Merge Split ' + branch
      current = await commit(wt, current, message, tip)
      pending = undefined
      const files = names(await runGit(wt.path, ['diff', '--name-only', '-z', previous, current, '--'])).length
      results.push({ branch, into: r.into, sha: await git(wt.path, 'rev-parse', '--short', current), subject: message.split('\n')[0]!, files, commits })
    }

    for (let attempt = 1; ; attempt++) {
      r.candidate = current
      Object.assign(r, await changes(wt.path, r.base, current))
      r.exitCode = null
      r.output = ''
      announce({ phase: attempt === 1 ? 'testing' : 'retesting', candidate: current, attempt, files: r.files, diff: r.diff })
      await testCandidate(target, r, opts, attempt)
      await checkCheckout(wt, current, 'all')
      await recheck(target)
      signal?.throwIfAborted()
      let passed = r.exitCode === 0
      let repairable = true
      if (passed && opts.inspect) {
        const checkout = wt
        const assertClean = async () => {
          signal?.throwIfAborted()
          await checkCheckout(checkout, current, 'all')
          await recheck(target)
        }
        const observed = await opts.inspect({
          worktree: structuredClone(checkout), branches: [...branches], attempt, candidate: current, signal,
          files: [...r.files], diff: r.diff, assertClean,
        })
        await assertClean()
        signal?.throwIfAborted()
        passed = observed.passed === true
        repairable = observed.repairable === true
        r.output += '\n' + observed.output
      }
      if (passed) {
        const proof = Object.freeze(Object.create(null)) as SplitMergeProof
        receipts.set(proof, { ...target, candidate: current, results })
        r.status = 'passed'
        r.proof = proof
        return r
      }
      r.status = 'failed'
      if (r.exitCode == null || !Number.isInteger(r.exitCode) || !repairable || !repair || !(r.repairs < limit)) return r
      const relatedBranches = branches.filter(name => paths.get(name)!.some(file => r.output.includes(file)))
      const branch = relatedBranches.at(-1) ?? branches.at(-1)!
      r.branch = branch
      await fix({ kind: 'tests', branch, branches: [...branches], relatedBranches: relatedBranches.length ? relatedBranches : [...branches],
        output: r.output, files: [...r.files], diff: r.diff, worktree: wt, candidate: current, attempt: r.repairs + 1, signal })
      signal?.throwIfAborted()
      const subject = 'Repair Split ' + branch + ' after failed verification'
      current = await commit(wt, current, subject)
      repaired = true
      Object.assign(results.at(-1)!, { sha: await git(wt.path, 'rev-parse', '--short', current), subject })
    }
  } catch (e) {
    r.status = signal?.aborted ? 'stopped' : e instanceof GitError && e.code === 'conflicts' ? 'conflict' : 'error'
    r.error = e instanceof Error ? e.message : String(e)
    if (e instanceof GitError && e.files) r.files = e.files
    return r
  } finally {
    if (wt) {
      try {
        // Never abort a conflict with partial edits. Keep failed repair snapshots
        // available in their original worktree for inspection and recovery.
        if (repaired && r.status !== 'passed') r.recoveryPath ??= wt.path
        else {
          if (pending && await pendingMerge(wt) === pending) {
            await checkCheckout(wt, current)
            await git(wt.path, 'merge', '--abort')
          }
          await cleanup(wt, current)
        }
      } catch (e) {
        if (existsSync(wt.path)) r.recoveryPath ??= wt.path
        if (r.status === 'passed') {
          r.status = 'error'
          r.error = e instanceof Error ? e.message : String(e)
        }
      }
    }
    if (signal?.aborted) r.status = 'stopped'
    if (r.status !== 'passed' && r.proof) {
      receipts.delete(r.proof)
      delete r.proof
    }
  }
}
