import { runRg } from './util'

export interface WorkspaceFiles {
  /** workspace-relative file paths, `/`-separated, sorted */
  files: string[]
  /** directories that contain at least one listed file, with a trailing `/` */
  dirs: string[]
  /** true when the listing hit `limit` */
  truncated: boolean
}

/**
 * List the files of a workspace for `@` mentions. Uses ripgrep, so `.gitignore`/`.ignore` are respected
 * (also outside git repos); dotfiles are included except `.git/`. Never throws: a failing ripgrep yields [].
 */
export async function listWorkspaceFiles(cwd: string, o: { limit?: number; signal?: AbortSignal } = {}): Promise<WorkspaceFiles> {
  const limit = o.limit ?? 20_000
  let out = ''
  try {
    const r = await runRg(['--files', '--hidden', '--no-require-git', '--glob', '!.git/', '--sort', 'path'], cwd, o.signal)
    if (r.code <= 1) out = r.stdout
  } catch {
    out = ''
  }
  const all = out.split('\n').filter(Boolean).map((f) => f.replace(/\\/g, '/').replace(/^\.\//, ''))
  const files = all.slice(0, limit)
  const dirs = new Set<string>()
  for (const f of files) {
    const parts = f.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/') + '/')
  }
  return { files, dirs: [...dirs].sort(), truncated: all.length > limit }
}
