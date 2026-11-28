/**
 * The agent's Edit / Write replace a file whole or not at all. They used to call writeFile on the file itself, which
 * empties it first: a full disk (ENOSPC / EDQUOT) or the app being killed half-way left the user's file cut off or
 * empty, with only an error to show for it. Now the new text goes to a temp file beside the real one (same folder,
 * so the rename stays on one disk), is flushed, then renamed over it; on failure the temp file is removed and the
 * original is untouched.
 * Kept as before:
 * - permission bits (a 755 script stays 755, a 600 file stays 600); a new file gets the usual umask default;
 * - a symlink is written through to the file it points at (the link stays a link);
 * - when renaming would change what the file is, it is written in place as before: a read-only file (so it is still
 *   refused, never replaced behind its back), a file with other hard links
 *   (they must all see the edit), a file whose owner or group the temp file can't be given (another account's file,
 *   a group we are not in), a dangling symlink,
 *   or a folder where a temp file can't be created / renamed (no write permission on the folder, a locked file on
 *   Windows). Those keep the old behaviour, never worse than before.
 * Clean-room; the usual temp-and-rename save of editors (VS Code, vim's backupcopy, git's lock files), no code taken.
 */
import { randomBytes } from 'node:crypto'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { errCode } from './fs-errors'

/** where the bytes really go, and how to write them there */
async function plan(abs: string): Promise<{ target: string; mode?: number; uid?: number; gid?: number; inPlace: boolean }> {
  let target = abs
  try {
    target = await fs.realpath(abs)
  } catch (e) {
    if (errCode(e) !== 'ENOENT') throw e
    // nothing there, or a link to nothing: writing through a dangling link creates its target (as before)
    const isLink = await fs.lstat(abs).then((s) => s.isSymbolicLink(), () => false)
    return { target: abs, inPlace: isLink }
  }
  const st = await fs.stat(target)
  // a read-only file: renaming over it would quietly replace it; writing in place fails with the real reason
  const writable = await fs.access(target, fs.constants.W_OK).then(() => true, () => false)
  return { target, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid, inPlace: st.nlink > 1 || !writable }
}

/** replace `abs` with `data` (see the module comment); throws the fs error the caller explains with fileErrorText */
export async function replaceFile(abs: string, data: string | Buffer): Promise<void> {
  const p = await plan(abs)
  if (p.inPlace) return fs.writeFile(abs, data)
  const tmp = path.join(path.dirname(p.target), `.${path.basename(p.target)}.agent-${randomBytes(4).toString('hex')}.tmp`)
  let fh: FileHandle
  try {
    fh = await fs.open(tmp, 'wx', p.mode ?? 0o666)
  } catch (e) {
    // a folder we may not create files in (but the file itself may be writable): write in place as before
    if (['EACCES', 'EPERM', 'EROFS'].includes(errCode(e) ?? '')) return fs.writeFile(abs, data)
    throw e
  }
  // the temp file must end up owned like the old one (a file of another account, a shared group); if we may not
  // hand it over, write in place as before
  if (p.uid !== undefined && p.gid !== undefined) {
    const t = await fh.stat()
    if (t.uid !== p.uid || t.gid !== p.gid) {
      const ok = await fh.chown(p.uid, p.gid).then(() => true, () => false)
      if (!ok) {
        await fh.close()
        await fs.rm(tmp, { force: true }).catch(() => undefined)
        return fs.writeFile(abs, data)
      }
    }
  }
  try {
    try {
      await fh.writeFile(data)
      if (p.mode !== undefined) await fh.chmod(p.mode)
      await fh.sync()
    } finally {
      await fh.close()
    }
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
  try {
    await fs.rename(tmp, p.target)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    // Windows: a file another program has open can't be renamed over; fall back to writing it in place
    if (['EPERM', 'EACCES', 'EBUSY'].includes(errCode(e) ?? '')) return fs.writeFile(abs, data)
    throw e
  }
}
