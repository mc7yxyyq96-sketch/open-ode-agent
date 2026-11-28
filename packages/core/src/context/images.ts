import fs from 'node:fs'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { fitImage } from './image-resize'

/**
 * BL-061b part 2: image tool results.
 *
 * A tool can return images next to its text (`ToolResult.images`, e.g. a browser screenshot or a
 * PNG opened with Read). The stored tool-result part keeps its plain text output (so search, export,
 * compaction and the UI stay text-based) and records the image files under
 * `providerOptions.agent.images`. Right before a model call, `attachToolImages` turns those into
 * image content for models that can see, and into a short note with the file path for text-only
 * models. Image bytes are read from disk at call time, never stored in the session.
 */

export interface ToolImage {
  /** absolute path of the image file */
  path: string
  /** IANA media type, e.g. image/png */
  mediaType: string
  width?: number
  height?: number
  bytes?: number
}

export interface VisionSettings {
  /** send tool images to the model: true / false, unset = decide from the model id */
  enabled?: boolean
  /** at most this many images (newest first) are attached per model call; older ones become a note (default 4) */
  maxImages?: number
  /**
   * BL-054b: a model that sees images ("provider/model" or "conn:<id>/<model>"). Text-only session models get
   * its description of each image instead of only the file path.
   */
  relay?: string
  /**
   * BL-282: PNGs larger than this many pixels are scaled down (area average) before they are sent; 0 = send as is.
   * Default 2560×1440. Only what the model gets changes; the file on disk stays as it is.
   */
  maxPixels?: number
}

export const DEFAULT_MAX_IMAGES = 4
/** larger images are not attached (most APIs reject ~5 MB+ per image) */
export const MAX_IMAGE_BYTES = 4_500_000
/** rough per-image cost used for the context estimate when the provider hasn't reported usage */
export const IMAGE_TOKEN_ESTIMATE = 1_600
/** namespace in the tool-result part's providerOptions (providers ignore namespaces they don't know) */
export const IMAGE_META_KEY = 'agent'

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}
const ALLOWED_IMAGE_MEDIA_TYPES = new Set(Object.values(IMAGE_TYPES))
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const GIF87_SIG = Buffer.from('GIF87a', 'ascii')
const GIF89_SIG = Buffer.from('GIF89a', 'ascii')

function hasImageSignature(buf: Buffer): boolean {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) return true
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  if (buf.length >= 6 && (buf.subarray(0, 6).equals(GIF87_SIG) || buf.subarray(0, 6).equals(GIF89_SIG))) return true
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true
  return false
}

/** media type for an image file name the model APIs accept (png, jpeg, gif, webp), else undefined */
export function imageMediaType(file: string): string | undefined {
  return IMAGE_TYPES[path.extname(file).toLowerCase()]
}

/**
 * Models known to accept images, by provider/model id. Unknown ids default to text-only
 * (settings `vision.enabled` overrides). Order matters: the first matching rule wins.
 */
const VISION_RULES: Array<[RegExp, boolean]> = [
  [/^mock\//i, false],
  [/deepseek/i, false],
  [/claude/i, true],
  [/(^|\/)(gpt-6|gpt-5|gpt-4o|gpt-4\.1|o3|o4)/i, true],
  [/gemini/i, true],
  [/(^|\/)qwen3\.8-flash-next\b|-vl\b|vl-|vision|qvq|glm-4(\.\d+)?v|kimi.*vision|pixtral|llava/i, true],
]

export function modelAcceptsImages(modelId: string, override?: boolean): boolean {
  if (typeof override === 'boolean') return override
  return VISION_RULES.find(([re]) => re.test(modelId))?.[1] ?? false
}

/** the image list recorded on a stored tool-result part */
export function toolImagesOf(part: any): ToolImage[] {
  const list = part?.providerOptions?.[IMAGE_META_KEY]?.images
  return Array.isArray(list) ? list.filter((x: any) => x && typeof x.path === 'string' && typeof x.mediaType === 'string') : []
}

/** providerOptions for a stored tool-result part carrying `images` (undefined when there are none) */
export function imageMeta(images: ToolImage[] | undefined): { [IMAGE_META_KEY]: { images: any[] } } | undefined {
  if (!images?.length) return undefined
  return { [IMAGE_META_KEY]: { images: images.map((i) => ({ ...i })) } }
}

/** number of images recorded in these messages (tool results and BL-054 user attachments; for the context estimate) */
export function countToolImages(messages: ModelMessage[]): number {
  let n = 0
  for (const m of messages) if ((m.role === 'tool' || m.role === 'user') && Array.isArray(m.content)) for (const p of m.content) n += toolImagesOf(p).length
  return n
}

/** BL-054: the images the user attached to a stored user message (recorded on its text part) */
export function userImagesOf(m: { role: string; content: unknown }): ToolImage[] {
  if (m.role !== 'user' || !Array.isArray(m.content)) return []
  return m.content.flatMap((p: any) => (p?.type === 'text' ? toolImagesOf(p) : []))
}

export interface AttachOptions {
  vision: boolean
  maxImages?: number
  /** file reader (tests) */
  read?: (file: string) => Buffer
  /** BL-054b: relay descriptions by image path (text-only models get them instead of a bare path note) */
  descriptions?: Map<string, { text: string; model: string }>
  /** BL-282: shrink PNGs over this many pixels before sending (0/unset = as is) */
  maxPixels?: number
  /** BL-282b: the model is on another machine: send the smaller of PNG / JPEG */
  compactImages?: boolean
  /** Where to place attached tool images: inline in `tool-result` content ('tool', default) or in a follow-up `user` message ('user', required for OpenAI Chat Completions). */
  toolImagePlacement?: 'tool' | 'user'
}

export interface AttachReport {
  attached: number
  /** BL-282: attached images that were scaled down first */
  resized?: number
  omitted: number
  missing: number
  /** images given to a text-only model as a relay description */
  described: number
}

/** BL-105: the name the user knows (the original file name of an attachment) when recorded, else the stored file's */
const shownName = (i: ToolImage) => {
  const n = (i as { name?: unknown }).name
  const raw = typeof n === 'string' && n.trim() ? n : path.basename(i.path)
  const clean = raw.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
  return clean || 'image'
}
const describe = (i: ToolImage) => `${shownName(i)}${i.width && i.height ? `, ${i.width}×${i.height}` : ''}`

/**
 * The messages the model sees: tool results with recorded images get the image content (vision
 * models, newest `maxImages` only) or a note pointing at the file (text-only models, older images,
 * missing or oversized files). The bookkeeping in providerOptions is dropped either way.
 * Messages without images are passed through unchanged (same objects).
 */
export function attachToolImages(messages: ModelMessage[], o: AttachOptions): { messages: ModelMessage[]; report: AttachReport } {
  const report: AttachReport = { attached: 0, omitted: 0, missing: 0, described: 0 }
  if (!countToolImages(messages)) return { messages, report }
  const read = o.read ?? ((f: string) => fs.readFileSync(f))
  const rawMax = o.maxImages ?? DEFAULT_MAX_IMAGES
  let budget = o.vision && Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 0
  const maxPreReadBytes = o.maxPixels && o.maxPixels > 0 ? MAX_IMAGE_BYTES * 6 : MAX_IMAGE_BYTES
  const out = messages.slice()
  // newest first, so the budget goes to the latest images
  /** files (within budget) and notes for one recorded image list; `who` words the notes */
  const take = (images: ToolImage[], who: 'tool' | 'user') => {
    const files: any[] = []
    const attachedImages: ToolImage[] = []
    const notes: string[] = []
    // within one part, keep the images in order but spend the budget on the last ones first
    const picked = new Array<{ img: ToolImage; data: Buffer; mediaType: string } | undefined>(images.length)
    for (let k = images.length - 1; k >= 0; k--) {
      const img = images[k]
      const what = who === 'user' ? `the user attached image ${describe(img)}` : `image ${describe(img)}`
      const desc = o.vision ? undefined : o.descriptions?.get(img.path)
      if (desc) {
        report.described++
        notes.push(`[${who === 'user' ? `the user attached image ${describe(img)}` : `image ${describe(img)}`}, saved at ${img.path}; you can't view images, so ${desc.model} described it:\n${desc.text}\n(end of description)]`)
        continue
      }
      if (!o.vision) {
        notes.push(who === 'user' ? `[${what}, saved at ${img.path}; this model can't view images]` : `[image ${describe(img)} saved at ${img.path}; this model can't view images]`)
        continue
      }
      if (!ALLOWED_IMAGE_MEDIA_TYPES.has(img.mediaType)) {
        report.omitted++
        notes.push(`[${what} has unsupported image media type (${img.mediaType}); it is at ${img.path}]`)
        continue
      }
      if (budget <= 0) {
        report.omitted++
        notes.push(`[earlier ${who === 'user' ? 'attached ' : ''}image ${describe(img)} left out to save context; it is still at ${img.path}]`)
        continue
      }
      if (!o.read) {
        let st: fs.Stats | undefined
        try {
          st = fs.statSync(img.path)
        } catch {}
        if (!st || !st.isFile()) {
          report.missing++
          notes.push(`[${who === 'user' ? 'attached ' : ''}image ${img.path} is no longer on disk]`)
          continue
        }
        if (st.size > maxPreReadBytes) {
          report.omitted++
          notes.push(`[${what} is too large to attach (${Math.round(st.size / 1e6)} MB); it is at ${img.path}]`)
          continue
        }
      }
      let data: Buffer | undefined
      try {
        data = read(img.path)
      } catch {}
      if (!data) {
        report.missing++
        notes.push(`[${who === 'user' ? 'attached ' : ''}image ${img.path} is no longer on disk]`)
        continue
      }
      if (!hasImageSignature(data)) {
        report.omitted++
        notes.push(`[${what} is not a supported image file; it is at ${img.path}]`)
        continue
      }
      let mediaType = img.mediaType
      if (o.maxPixels && o.maxPixels > 0) {
        const fit = fitImage(data, img.mediaType, o.maxPixels, { compact: o.compactImages })
        if (fit.resized) {
          data = fit.data
          mediaType = fit.mediaType
          report.resized = (report.resized ?? 0) + 1
        }
      }
      if (data.byteLength > MAX_IMAGE_BYTES) {
        report.omitted++
        notes.push(`[${what} is too large to attach (${Math.round(data.byteLength / 1e6)} MB); it is at ${img.path}]`)
        continue
      }
      picked[k] = { img, data, mediaType }
      budget--
      report.attached++
    }
    images.forEach((img, k) => {
      const got = picked[k]
      if (got) {
        attachedImages.push(got.img)
        files.push({ type: 'file', mediaType: got.mediaType, filename: shownName(img), data: { type: 'data', data: got.data.toString('base64') } })
      }
    })
    notes.reverse()
    return { files, notes, attachedImages }
  }
  /** a part without the image bookkeeping in providerOptions */
  const strip = (p: any) => {
    const { [IMAGE_META_KEY]: _meta, ...restOpts } = p.providerOptions ?? {}
    const base = { ...p, ...(Object.keys(restOpts).length ? { providerOptions: restOpts } : {}) }
    if (!Object.keys(restOpts).length) delete base.providerOptions
    return base
  }
  const userPlacement = o.toolImagePlacement === 'user'
  let toolRunEnd = -1
  let toolRunChunks: any[][] = []
  const flushToolRun = () => {
    if (userPlacement && toolRunEnd >= 0 && toolRunChunks.length) {
      const files = toolRunChunks.flat()
      const note = files.length === 1 ? '[Tool image attached from the tool result above.]' : '[Tool images attached from the tool results above.]'
      out.splice(toolRunEnd + 1, 0, { role: 'user', content: [{ type: 'text', text: note }, ...files] } as ModelMessage)
    }
    toolRunEnd = -1
    toolRunChunks = []
  }
  // newest first, so the budget goes to the latest images
  for (let mi = out.length - 1; mi >= 0; mi--) {
    const m = out[mi]
    if (m.role !== 'tool') flushToolRun()
    else if (toolRunEnd < 0) toolRunEnd = mi
    if ((m.role !== 'tool' && m.role !== 'user') || !Array.isArray(m.content) || !m.content.some((p) => toolImagesOf(p).length)) continue
    if (m.role === 'user') {
      // BL-054: the user's attachments follow the text they were sent with
      const parts: any[] = []
      const list = m.content as any[]
      const done: any[][] = new Array(list.length)
      for (let pi = list.length - 1; pi >= 0; pi--) {
        const p = list[pi]
        const images = p?.type === 'text' ? toolImagesOf(p) : []
        if (!images.length) {
          done[pi] = [p]
          continue
        }
        const { files, notes } = take(images, 'user')
        const text = [p.text, ...notes].filter((t: string) => t && t.trim()).join('\n')
        done[pi] = [...(text ? [{ ...strip(p), text }] : []), ...files]
      }
      for (const d of done) parts.push(...d)
      out[mi] = { ...m, content: parts } as ModelMessage
      continue
    }
    const parts = m.content.slice()
    for (let pi = parts.length - 1; pi >= 0; pi--) {
      const p = parts[pi] as any
      const images = toolImagesOf(p)
      if (!images.length || p.type !== 'tool-result') continue
      const base = strip(p)
      const text: string = p.output?.type === 'text' || p.output?.type === 'error-text' ? String(p.output.value) : JSON.stringify(p.output?.value ?? '')
      const { files, notes, attachedImages } = take(images, 'tool')
      if (!files.length) {
        parts[pi] = { ...base, output: { type: p.output?.type === 'error-text' ? 'error-text' : 'text', value: [text, ...notes].join('\n') } }
        continue
      }
      if (userPlacement) {
        toolRunChunks.unshift(files)
        const attachedNote =
          attachedImages.length === 1
            ? `[image ${describe(attachedImages[0]!)} attached in the following user message]`
            : `[${attachedImages.length} images (${attachedImages.map(describe).join(', ')}) attached in the following user message]`
        parts[pi] = { ...base, output: { type: p.output?.type === 'error-text' ? 'error-text' : 'text', value: [text, ...notes, attachedNote].join('\n') } }
        continue
      }
      parts[pi] = { ...base, output: { type: 'content', value: [{ type: 'text', text: [text, ...notes].join('\n') }, ...files] } }
    }
    out[mi] = { ...m, content: parts } as ModelMessage
  }
  flushToolRun()
  return { messages: out, report }
}

/** width × height from a PNG, JPEG, GIF or WebP header (undefined when unknown) */
export function imageSize(buf: Uint8Array): { width: number; height: number } | undefined {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16)
    if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
    if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') {
      const v = b.readUInt32LE(21)
      return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }
    }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return undefined
      const marker = b[i + 1]
      const len = b.readUInt16BE(i + 2)
      // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) }
      i += 2 + len
    }
  }
  return undefined
}
