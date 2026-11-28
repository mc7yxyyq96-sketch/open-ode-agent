/**
 * FE-a: the editable file panel (BL-106 code peek, made editable). Everything a hand edit may touch is decided here, on
 * the server side, never only in the renderer:
 * - the same guard as the read-only peek (inside the folder even through symlinks / `..`, secret file names such as
 *   .env and keys, Read deny rules), plus: Edit deny rules, nothing inside `.git/`, text only (no NUL, valid UTF-8),
 *   at most `EDIT_LIMITS.maxBytes`;
 * - a save names the version it was based on (`baseHash` = sha256 of the bytes it opened). When the file changed on
 *   disk since, nothing is written: the caller gets the version on disk to compare. Overwriting it anyway needs that
 *   version's hash (`overwrite`), so you can only overwrite what you have seen;
 * - line endings and a BOM stay as the file had them; the write goes to a temp file next to it and is renamed over it
 *   (a crash never leaves half a file; a hard link to outside the folder is not written through);
 * - `editFileWithPoint` keeps the bytes before and after in a 「时光倒流」 restore point (INV-2a, kind 'edit'), so the
 *   save can be undone in one step with the usual undo (POST /api/sessions/:id/rewind/undo), and tells the agent.
 * Clean-room. Ideas from VS Code's "file is newer on disk" compare/overwrite choice, Claude Code / Codex / OpenCode
 * (the agent re-reads a file the user touched), and Yan's single-step undo; no code taken.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PermissionEngine, type PermissionRules } from '../permission/engine'
import { peekGuard, type PeekRefusal } from './peek'
import { addRewindNote, blobHash } from '../session/checkpoints'
import { saveRestorePoint } from '../session/restore-point'
import type { SessionStore } from '../session/store'

/** why a file can't be edited in the panel (the UI explains each one) */
export type EditRefusal = PeekRefusal | 'edit-denied' | 'vcs' | 'too-large' | 'encoding'

export const EDIT_LIMITS = { maxBytes: 512 * 1024 }

export type EditEol = 'lf' | 'crlf' | 'mixed'

export interface EditableFile {
  ok: true
  /** absolute, symlinks resolved (where the bytes are) */
  path: string
  /** workspace-relative, `/`-separated */
  rel: string
  /** the text with `\n` line breaks and no BOM (what an editor shows) */
  text: string
  /** sha256 of the bytes on disk (the version a save is based on) */
  hash: string
  size: number
  mtimeMs: number
  /** how the file breaks lines; 'mixed' saves with the more common one */
  eol: EditEol
  bom: boolean
}
export type EditRefused = { ok: false; code: EditRefusal; rel: string; message: string }
export type EditOpen = EditableFile | EditRefused

const MSG: Record<Exclude<EditRefusal, PeekRefusal>, string> = {
  'edit-denied': 'An Edit deny rule in your settings covers this file.',
  vcs: 'Files inside .git are managed by git and are not edited here.',
  'too-large': 'Too large to edit here.',
  encoding: 'Not UTF-8 text, so it is not edited here.',
}

type Guard = { ok: true; real: string; rel: string; st: fs.Stats; bytes: Buffer } | EditRefused

function editGuard(cwd: string, file: string, o: { rules?: PermissionRules; maxBytes?: number }): Guard {
  const g = peekGuard(cwd, file, o.rules)
  if (!g.ok) return g
  const no = (code: EditRefusal, message = MSG[code as keyof typeof MSG]): EditRefused => ({ ok: false, code, rel: g.rel, message })
  const root = path.resolve(cwd)
  let realRoot = root
  try {
    realRoot = fs.realpathSync(root)
  } catch {}
  const realRel = path.relative(realRoot, g.real).split(path.sep)
  if (g.rel.split('/').includes('.git') || realRel.includes('.git')) return no('vcs')
  const engine = new PermissionEngine({ rules: o.rules, cwd: root })
  const abs = path.resolve(root, file)
  if (engine.denyReason({ tool: 'Edit', kind: 'edit', paths: [abs, path.join(root, ...realRel)] })) return no('edit-denied')
  const max = o.maxBytes ?? EDIT_LIMITS.maxBytes
  if (g.st.size > max) return no('too-large', `Too large to edit here (${g.st.size} bytes; the limit is ${max}). Use your editor.`)
  const bytes = fs.readFileSync(g.real)
  if (bytes.length > max) return no('too-large', `Too large to edit here (${bytes.length} bytes; the limit is ${max}). Use your editor.`)
  if (bytes.includes(0)) return no('binary', 'Binary file, so it is not edited here.')
  return { ok: true, real: g.real, rel: g.rel, st: g.st, bytes }
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** bytes → what the editor shows; undefined when the bytes are not valid UTF-8 */
export function decodeForEdit(bytes: Buffer): { text: string; eol: EditEol; bom: boolean } | undefined {
  const bom = bytes.subarray(0, 3).equals(BOM)
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bom ? bytes.subarray(3) : bytes)
  } catch {
    return undefined
  }
  const crlf = raw.split('\r\n').length - 1
  const lf = raw.split('\n').length - 1 - crlf
  const eol: EditEol = crlf === 0 ? 'lf' : lf === 0 ? 'crlf' : 'mixed'
  return { text: crlf ? raw.replace(/\r\n/g, '\n') : raw, eol, bom }
}

/** what the editor sends → the bytes to write, the way the file breaks lines (mixed → the more common break) */
export function encodeForSave(text: string, f: { eol: EditEol; bom: boolean }, crlfWins = f.eol === 'crlf'): Buffer {
  const lf = text.replace(/\r\n/g, '\n')
  const body = Buffer.from(crlfWins ? lf.replace(/\n/g, '\r\n') : lf, 'utf8')
  return f.bom ? Buffer.concat([BOM, body]) : body
}

const crlfMostly = (bytes: Buffer) => {
  const s = bytes.toString('latin1')
  const crlf = s.split('\r\n').length - 1
  return crlf > s.split('\n').length - 1 - crlf
}

function view(real: string, rel: string, bytes: Buffer, st: fs.Stats): EditOpen {
  const d = decodeForEdit(bytes)
  if (!d) return { ok: false, code: 'encoding', rel, message: MSG.encoding }
  return { ok: true, path: real, rel, text: d.text, hash: blobHash(bytes), size: bytes.length, mtimeMs: st.mtimeMs, eol: d.eol, bom: d.bom }
}

/** open a workspace file for the editable panel (same guards as a save) */
export function openForEdit(cwd: string, file: string, o: { rules?: PermissionRules; maxBytes?: number } = {}): EditOpen {
  const g = editGuard(cwd, file, o)
  if (!g.ok) return g
  return view(g.real, g.rel, g.bytes, g.st)
}

export type SaveEditResult =
  | { ok: true; unchanged: boolean; file: EditableFile; before: Buffer; after: Buffer }
  /** changed on disk since `baseHash`: nothing was written; `current` is what is there now */
  | { ok: false; code: 'conflict'; rel: string; message: string; current: EditableFile }
  | EditRefused

export interface SaveEditInput {
  text: string
  /** hash of the version the edit started from */
  baseHash: string
  /** write over a newer version on disk, but only this one (its hash, as returned in a conflict) */
  overwrite?: string
  rules?: PermissionRules
  maxBytes?: number
}

/** write a hand edit (see the module comment); never writes over a version the caller has not seen */
export function saveEdit(cwd: string, file: string, i: SaveEditInput): SaveEditResult {
  const g = editGuard(cwd, file, i)
  if (!g.ok) return g
  const now = blobHash(g.bytes)
  if (now !== i.baseHash && now !== i.overwrite) {
    const cur = view(g.real, g.rel, g.bytes, g.st)
    if (!cur.ok) return cur
    return { ok: false, code: 'conflict', rel: g.rel, message: 'The file changed on disk after you opened it.', current: cur }
  }
  const was = decodeForEdit(g.bytes)
  if (!was) return { ok: false, code: 'encoding', rel: g.rel, message: MSG.encoding }
  if (i.text.includes('\0')) return { ok: false, code: 'binary', rel: g.rel, message: 'The text contains a NUL character, so it is not saved.' }
  const after = encodeForSave(i.text, was, was.eol === 'mixed' ? crlfMostly(g.bytes) : was.eol === 'crlf')
  const max = i.maxBytes ?? EDIT_LIMITS.maxBytes
  if (after.length > max) return { ok: false, code: 'too-large', rel: g.rel, message: `The edited text is too large to save here (${after.length} bytes; the limit is ${max}).` }
  if (after.equals(g.bytes)) {
    const v = view(g.real, g.rel, g.bytes, g.st)
    return v.ok ? { ok: true, unchanged: true, file: v, before: g.bytes, after } : v
  }
  const tmp = path.join(path.dirname(g.real), `.${path.basename(g.real)}.hi-edit-${randomBytes(4).toString('hex')}.tmp`)
  try {
    fs.writeFileSync(tmp, after, { flag: 'wx', mode: g.st.mode & 0o7777 })
    fs.chmodSync(tmp, g.st.mode & 0o7777)
    fs.renameSync(tmp, g.real)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
  const st = fs.statSync(g.real)
  const v = view(g.real, g.rel, after, st)
  if (!v.ok) return v
  return { ok: true, unchanged: false, file: v, before: g.bytes, after }
}

export type EditWithPointResult =
  | { ok: true; unchanged: boolean; file: EditableFile; /** the restore point that undoes this save (none when nothing changed) */ restorePoint?: number }
  | Exclude<SaveEditResult, { ok: true }>
  | { ok: false; code: 'no-chat'; rel: string; message: string }

/**
 * A save from the panel of chat `sessionId`: the folder must be that chat's, the chat must keep checkpoints (else nothing
 * is written: every save has to be undoable), and the save leaves a restore point and a note for the agent.
 */
export function editFileWithPoint(o: { store: SessionStore; sessionId: string; cwd: string; file: string; now?: number } & SaveEditInput): EditWithPointResult {
  const s = o.store.get(o.sessionId)
  const cps = o.store.checkpoints
  const rel = o.file
  if (!s) return { ok: false, code: 'no-chat', rel, message: 'Unknown chat.' }
  if (!cps) return { ok: false, code: 'no-chat', rel, message: 'This chat keeps no restore points, so files are not edited from it.' }
  const root = path.resolve(o.cwd)
  if (path.resolve(s.meta.cwd) !== root) return { ok: false, code: 'outside', rel, message: "This folder is not the chat's folder." }
  const r = saveEdit(root, o.file, o)
  if (!r.ok) return r
  if (r.unchanged) return { ok: true, unchanged: true, file: r.file }
  const before = cps.putBlob(r.before)
  const after = cps.putBlob(r.after)
  const restorePoint = saveRestorePoint(cps, o.sessionId, { [r.file.path]: { before, after } }, { kind: 'edit', toIndex: s.messages.length, prompt: r.file.rel, conversation: false }, o.now)
  addRewindNote(o.store, o.sessionId, `The user edited ${r.file.rel} by hand (file panel), so it may differ from what this conversation shows. Read it again before editing it.`)
  return { ok: true, unchanged: false, file: r.file, restorePoint }
}
