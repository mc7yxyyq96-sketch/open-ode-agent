import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { imageSize, MAX_IMAGE_BYTES, type ToolImage } from './images'

/**
 * BL-054: images the user attaches to a message (pasted, dropped or picked in the desktop composer).
 *
 * They are written once under `<home>/.ode/attachments/<session id>/` (dir 0700, files 0600) and the
 * user message records their paths like tool images do, so the bytes never go into the session store.
 * The type is decided from the file's own header, never from the name or the client's claim.
 */

export const MAX_ATTACHMENTS = 6
/** same cap as tool images: most model APIs reject ~5 MB+ per image */
export const MAX_ATTACHMENT_BYTES = MAX_IMAGE_BYTES

export interface AttachmentInput {
  /** original file name (only used for display; the stored name is generated) */
  name?: string
  /** what the client says it is; must agree with the bytes */
  mediaType?: string
  /** base64 image bytes (a `data:` URL prefix is accepted) */
  data: string
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** png / jpeg / gif / webp from the first bytes, else undefined */
export function sniffImageType(b: Uint8Array): string | undefined {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && String.fromCharCode(...b.subarray(0, 4)) === 'GIF8') return 'image/gif'
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return undefined
}

export function attachmentDir(home: string, sessionId: string): string {
  return path.join(home, '.ode', 'attachments', sessionId.replace(/[^\w.-]/g, '_'))
}

export class AttachmentError extends Error {}

/** check and decode a list of attachments (throws AttachmentError with a message for the user) */
export function decodeAttachments(list: unknown): Array<{ name: string; mediaType: string; bytes: Buffer }> {
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new AttachmentError('attachments must be a list')
  if (list.length > MAX_ATTACHMENTS) throw new AttachmentError(`at most ${MAX_ATTACHMENTS} images per message`)
  return list.map((a: any, i) => {
    const label = typeof a?.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 120) : `image ${i + 1}`
    if (!a || typeof a.data !== 'string' || !a.data) throw new AttachmentError(`${label}: no image data`)
    const raw = a.data.replace(/^data:[^;,]*;base64,/, '')
    if (raw.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 8) throw new AttachmentError(`${label} is larger than ${Math.round(MAX_ATTACHMENT_BYTES / 1e6 * 10) / 10} MB`)
    const bytes = Buffer.from(raw, 'base64')
    if (!bytes.byteLength) throw new AttachmentError(`${label}: no image data`)
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new AttachmentError(`${label} is larger than ${Math.round(MAX_ATTACHMENT_BYTES / 1e6 * 10) / 10} MB`)
    const mediaType = sniffImageType(bytes)
    if (!mediaType) throw new AttachmentError(`${label} is not a PNG, JPEG, GIF or WebP image`)
    if (typeof a.mediaType === 'string' && a.mediaType && a.mediaType.toLowerCase() !== mediaType && !(a.mediaType.toLowerCase() === 'image/jpg' && mediaType === 'image/jpeg'))
      throw new AttachmentError(`${label} says ${a.mediaType} but is ${mediaType}`)
    return { name: label, mediaType, bytes }
  })
}

/** write decoded attachments for a session; returns what the user message records */
export function saveAttachments(home: string, sessionId: string, list: Array<{ name: string; mediaType: string; bytes: Buffer }>): Array<ToolImage & { name: string }> {
  if (!list.length) return []
  const dir = attachmentDir(home, sessionId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return list.map((a) => {
    const file = path.join(dir, `${Date.now().toString(36)}-${randomBytes(5).toString('hex')}.${EXT[a.mediaType]}`)
    fs.writeFileSync(file, a.bytes, { mode: 0o600 })
    const size = imageSize(a.bytes)
    return { path: file, mediaType: a.mediaType, ...(size ?? {}), bytes: a.bytes.byteLength, name: a.name }
  })
}

/** a file name for messages: the last path segment, cut to 120 characters */
const displayName = (file: string) => path.basename(file).slice(0, 120) || 'image'

/**
 * BL-105: read an image file the user named (CLI `--image` / `/attach`) and check it the same way as pasted
 * images: it must exist, be a regular file within the size cap, and be PNG / JPEG / GIF / WebP by its bytes.
 * `~/` is expanded against `home`; relative paths resolve against `cwd`. Throws AttachmentError.
 */
export function readImageFile(file: string, o: { cwd: string; home?: string }): { name: string; mediaType: string; bytes: Buffer; path: string } {
  const raw = file.trim()
  if (!raw) throw new AttachmentError('no file given')
  const expanded = raw === '~' || raw.startsWith('~/') ? path.join(o.home ?? process.env.HOME ?? '', raw.slice(1)) : raw
  const abs = path.resolve(o.cwd, expanded)
  const name = displayName(abs)
  let st: fs.Stats
  try {
    st = fs.statSync(abs)
  } catch {
    throw new AttachmentError(`${raw}: no such file`)
  }
  if (st.isDirectory()) throw new AttachmentError(`${raw} is a folder, not an image`)
  if (!st.isFile()) throw new AttachmentError(`${raw} is not a regular file`)
  if (st.size === 0) throw new AttachmentError(`${name} is empty`)
  if (st.size > MAX_ATTACHMENT_BYTES) throw new AttachmentError(`${name} is larger than ${Math.round((MAX_ATTACHMENT_BYTES / 1e6) * 10) / 10} MB`)
  const bytes = fs.readFileSync(abs)
  const mediaType = sniffImageType(bytes)
  if (!mediaType) throw new AttachmentError(`${name} is not a PNG, JPEG, GIF or WebP image`)
  return { name, mediaType, bytes, path: abs }
}
