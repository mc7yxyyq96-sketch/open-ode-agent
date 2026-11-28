/**
 * A settings file read as text whatever saved it. Windows Notepad (before 1903) and some editors add a UTF-8 BOM,
 * and Windows PowerShell 5's `>` / `Out-File` save UTF-16 with a BOM. JSON.parse refuses the BOM, so a
 * hand-edited ~/.ode/settings.json used to stop the agent from starting with "Invalid JSON … Unexpected token".
 */
import fs from 'node:fs'
import path from 'node:path'

export function decodeSettingsText(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1))).swap16().toString('utf16le')
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8')
  return buf.toString('utf8')
}

export const readSettingsText = (file: string): string => decodeSettingsText(fs.readFileSync(file))

/**
 * Save a settings JSON file whole or not at all. A plain writeFileSync truncates the file first, so a full disk
 * (ENOSPC), a crash or a power cut in the middle left ~/.ode/settings.json empty or cut off: every provider key and
 * switch in it was gone and the next start refused the broken JSON. See writeTextAtomic.
 */
export function writeSettingsJson(file: string, value: unknown): void {
  writeTextAtomic(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

/**
 * Replace a file's text whole or not at all, for anything the user wrote or would miss (custom instructions, a skill
 * they edited, a script draft, a channel's saved state). The text goes to a temp file beside the real one (beside the
 * link target when the file is a symlink, so the link stays a link) and is renamed over it only once fully written;
 * the old file's permission bits are kept, and `mode` is used for a file that does not exist yet.
 */
export function writeTextAtomic(file: string, text: string, o: { mode?: number } = {}): void {
  let target = file
  let mode = o.mode
  try {
    target = fs.realpathSync(file)
    mode = fs.statSync(target).mode & 0o777
  } catch {
    // no file yet: create it next to where it was asked for
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`
  try {
    fs.writeFileSync(tmp, text, mode === undefined ? {} : { mode })
    if (mode !== undefined) fs.chmodSync(tmp, mode)
    fs.renameSync(tmp, target)
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // best effort; the real file is untouched either way
    }
    throw e
  }
}
