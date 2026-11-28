/**
 * Clear words for a file tool that hit a file-system error. Read and Edit used to answer every failure with
 * "File not found", so on a file the app may not read (permissions, owner) the agent was told it did not exist,
 * tried Write, got "already exists. Read it first", and went round in circles. Edit / Write on a read-only file, a
 * folder in the way, a file another program holds locked or a full disk threw Node's raw error, and Glob in a missing
 * folder said "spawn …/rg ENOENT" (as if ripgrep were missing). Clean-room; the codes are Node's errno names.
 */
import fs from 'node:fs/promises'

export type FileOp = 'read' | 'write' | 'list'
const VERB: Record<FileOp, string> = { read: 'read', write: 'write', list: 'list' }

/** the Node error code of `e` (`ENOENT`, `EACCES`…), if any */
export function errCode(e: unknown): string | undefined {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' ? c : undefined
}

/** one line (and a hint) for the model and the tool row; `shown` is the path as the model wrote it */
export function fileErrorText(e: unknown, shown: string, op: FileOp): string {
  const verb = VERB[op]
  switch (errCode(e)) {
    case 'ENOENT':
      return op === 'list' ? `Folder not found: ${shown}` : `File not found: ${shown}`
    case 'ENOTDIR':
    case 'EEXIST':
      return `Cannot ${verb} ${shown}: part of the path is a file, not a folder.`
    case 'EISDIR':
      return op === 'write' ? `${shown} is a directory, not a file. Write to a file path inside it.` : `${shown} is a directory. Use Glob to list files.`
    case 'EACCES':
      return `Permission denied: cannot ${verb} ${shown}. This app is not allowed to ${verb} it; check its permissions and owner${op === 'write' ? ', or whether it is read-only' : '. Do not assume it is missing'}.`
    case 'EPERM':
      return `Permission denied: cannot ${verb} ${shown}. This app is not allowed to ${verb} it, or another program has it locked; check its permissions, or close that program.`
    case 'EBUSY':
    case 'ETXTBSY':
      return `${shown} is in use by another program, so it cannot be ${op === 'write' ? 'changed' : 'read'} now. Close that program (or wait for it to finish) and try again.`
    case 'EROFS':
      return `Cannot ${verb} ${shown}: the disk or folder is read-only.`
    case 'ENOSPC':
    case 'EDQUOT':
      return `Cannot ${verb} ${shown}: the disk is full. Free some space and try again.`
    default: {
      const msg = e instanceof Error ? e.message : String(e)
      return `Cannot ${verb} ${shown}: ${msg}`
    }
  }
}

/** a folder Glob / Grep is about to search: undefined when it can be listed, else the words to return */
export async function folderProblem(abs: string, shown: string): Promise<string | undefined> {
  try {
    const st = await fs.stat(abs)
    if (!st.isDirectory()) return `${shown} is a file, not a folder. Use Read to read it.`
    await fs.access(abs, fs.constants.R_OK | fs.constants.X_OK)
    return undefined
  } catch (e) {
    return fileErrorText(e, shown, 'list')
  }
}
