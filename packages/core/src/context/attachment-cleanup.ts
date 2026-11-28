import fs from 'node:fs'
import path from 'node:path'
import type { SessionStore } from '../session/store'
import { deleteChatTree } from '../session/chat-delete'
import { attachmentDir } from './attachments'

/**
 * Deleting a chat also frees the pictures you attached to it (`<home>/.ode/attachments/<session id>/`).
 *
 * A fork copies the messages and so points at the same files, and a chat can name a file in its text or a tool call,
 * so a picture is only removed when no remaining chat could still use it: every chat that is a fork or a sub-agent,
 * and every chat whose text mentions the folder, is read (messages and restore points), and a file whose name shows
 * up anywhere there stays. Only the files this app wrote are touched (generated names, plain files, never a sub-folder
 * or a link); a folder goes only when it ends up empty, and never while a remaining chat owns it. Anything unexpected
 * keeps everything.
 */

/** the names `saveAttachments` gives the files */
const OWN_FILE = /^[0-9a-z]+-[0-9a-f]{10}\.(png|jpg|gif|webp)$/

export interface AttachmentCleanup {
  /** files removed */
  removed: number
  /** files kept because another chat still uses them (or they are not ours) */
  kept: number
}

/** every string inside a stored value */
function strings(v: unknown, out: string[], depth = 0): void {
  if (depth > 40) return
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) strings(x, out, depth + 1)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out, depth + 1)
}

/**
 * The attachment folders a chat's messages point into (its own and, for a fork, the chat it was copied from).
 * Call before deleting the chat and hand the result to `removeChatAttachments`, so the last fork to go also frees
 * the pictures of an original that was deleted before it.
 */
export function chatPictureFolders(home: string, store: SessionStore, id: string): string[] {
  const root = path.join(home, '.ode', 'attachments') + path.sep
  const out = new Set<string>()
  try {
    const texts: string[] = []
    strings(store.get(id)?.messages, texts)
    for (const t of texts) if (t.startsWith(root) && !t.includes('\0')) out.add(path.dirname(t))
  } catch {}
  return [...out].filter((d) => path.dirname(d) + path.sep === root)
}

/** Remove the attachment files of deleted chats `ids` (call after they are gone from `store`), plus `folders` from `chatPictureFolders`. */
export function removeChatAttachments(home: string, store: SessionStore, ids: string[], folders: string[] = []): AttachmentCleanup {
  const res: AttachmentCleanup = { removed: 0, kept: 0 }
  const keep = (n: number) => ((res.kept += n), res)
  let list: Array<{ dir: string; names: string[] }> = []
  let seen: string
  try {
    const left = store.list()
    // a folder a remaining chat owns is left alone (also ids that only differ in characters the folder name replaces)
    const owned = new Set(left.map((m) => attachmentDir(home, m.id)))
    list = [...new Set([...ids.map((id) => attachmentDir(home, id)), ...folders])].flatMap((dir) => {
      let names: string[]
      try {
        names = fs.readdirSync(dir)
      } catch {
        return []
      }
      if (owned.has(dir)) return (keep(names.length), [])
      return names.length ? [{ dir, names }] : []
    })
    if (!list.length) return res
    const read = new Set(left.filter((m) => m.forkedFrom || m.parentId).map((m) => m.id))
    for (const f of list) for (const hit of store.search(`"${path.basename(f.dir)}"`, 100_000)) read.add(hit.id)
    const texts: string[] = []
    for (const id of read) {
      const s = store.get(id)
      if (!s) continue
      strings(s.messages, texts)
      for (const cp of store.checkpoints?.list(id) ?? []) strings(cp.restore, texts) // undo of a rewind puts its messages back
    }
    seen = texts.join('\n')
  } catch {
    return keep(list.reduce((n, f) => n + f.names.length, 0)) // nothing removed yet: keep everything
  }
  for (const f of list) {
    for (const name of f.names) {
      const file = path.join(f.dir, name)
      let ok = OWN_FILE.test(name) && !seen.includes(name)
      if (ok)
        try {
          ok = fs.lstatSync(file).isFile()
          if (ok) fs.unlinkSync(file)
        } catch {
          ok = false
        }
      if (ok) res.removed++
      else res.kept++
    }
    try {
      if (!fs.readdirSync(f.dir).length) fs.rmdirSync(f.dir)
    } catch {}
  }
  return res
}

/** Delete a chat with its sub-agent transcripts, then the pictures nothing else uses (CLI); the ids deleted, empty when there was no such chat. */
export function deleteChatAndPictures(home: string, store: SessionStore, id: string): string[] {
  const folders = chatPictureFolders(home, store, id)
  const gone = deleteChatTree(store, id)
  if (gone.length) removeChatAttachments(home, store, gone, folders)
  return gone
}
