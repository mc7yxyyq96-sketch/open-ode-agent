import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { generateText, type LanguageModel, type ModelMessage } from 'ai'
import { MAX_IMAGE_BYTES, toolImagesOf, type ToolImage } from './images'
import { fitImage } from './image-resize'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/**
 * BL-054b: vision relay. A session on a text-only model can name a model that sees images
 * (settings `vision.relay`, e.g. "anthropic/claude-sonnet-4-5" or "conn:<id>/<model>"). Before each
 * model call, attached and tool images in the context are described by the relay model and the
 * description goes into the text-only model's context instead of a bare file path.
 * Descriptions are cached per image content + relay model (memory and `~/.ode/cache/vision`).
 */

export const RELAY_SYSTEM_PROMPT =
  'You are describing an image for a coding assistant that cannot see images. Describe what is shown precisely and compactly: ' +
  'transcribe all readable text, code, error messages and UI labels verbatim; describe layout, colors and notable details; ' +
  'for diagrams and charts give the structure and values. No preamble, no speculation beyond what is visible. At most 300 words.'

/** new descriptions per model call at most (newest images first; older ones keep their path note until a later call) */
export const DEFAULT_RELAY_MAX_NEW = 4
/** descriptions longer than this are cut (keeps one image from filling the context) */
export const MAX_DESCRIPTION_CHARS = 4_000

export interface ImageDescription {
  text: string
  /** relay model id that wrote it */
  model: string
}

export interface RelayResult {
  /** descriptions by image path (cached and new) */
  descriptions: Map<string, ImageDescription>
  /** images described by a model call during this relay pass */
  fresh: Array<{ path: string; name: string }>
  /** images served from the cache */
  cached: number
  failed: Array<{ path: string; name: string; error: string }>
  usage?: { inputTokens: number; outputTokens: number }
  durationMs: number
}

const cacheKey = (sha: string, model: string) => createHash('sha256').update(`${model}\n${sha}`).digest('hex').slice(0, 40)

/** Descriptions by image bytes + relay model; disk entries are JSON files (0600) under `dir` when set. */
export class VisionRelayCache {
  private mem = new Map<string, ImageDescription>()
  constructor(readonly dir?: string) {}
  get(sha: string, model: string): ImageDescription | undefined {
    const k = cacheKey(sha, model)
    const hit = this.mem.get(k)
    if (hit || !this.dir) return hit
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dir, `${k}.json`), 'utf8'))
      if (v && typeof v.text === 'string' && v.model === model) {
        const d = { text: v.text, model }
        this.mem.set(k, d)
        return d
      }
    } catch {}
    return undefined
  }
  set(sha: string, d: ImageDescription) {
    const k = cacheKey(sha, d.model)
    this.mem.set(k, d)
    if (!this.dir) return
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(path.join(this.dir, `${k}.json`), JSON.stringify({ ...d, at: new Date().toISOString() }) + '\n', { mode: 0o600 })
    } catch {}
  }
}

export const visionCacheDir = (home: string) => path.join(home, '.ode', 'cache', 'vision')

/** every image recorded in these messages (user attachments and tool results), oldest first, unique by path */
export function contextImages(messages: ModelMessage[]): ToolImage[] {
  const seen = new Set<string>()
  const out: ToolImage[] = []
  for (const m of messages) {
    if ((m.role !== 'tool' && m.role !== 'user') || !Array.isArray(m.content)) continue
    for (const p of m.content) for (const i of toolImagesOf(p)) if (!seen.has(i.path)) seen.add(i.path), out.push(i)
  }
  return out
}

export interface RelayOptions {
  model: LanguageModel
  /** relay model id (shown to the text model and the user) */
  id: string
  cache: VisionRelayCache
  signal?: AbortSignal
  maxNew?: number
  read?: (file: string) => Buffer
  /** BL-282: scale pictures above this many pixels down first (0/unset = as they are) */
  maxPixels?: number
  /** BL-282b: the relay model is on another machine: send the smaller of PNG / JPEG */
  compactImages?: boolean
  /** BL-282: extra call options for the relay call (e.g. thinking off on a local model) */
  providerOptions?: Record<string, Record<string, any>>
}

/** Describe the context's images with the relay model (cache first). Failures leave the image to its path note. */
export async function relayImages(messages: ModelMessage[], o: RelayOptions): Promise<RelayResult> {
  const t0 = Date.now()
  const read = o.read ?? ((f: string) => fs.readFileSync(f))
  const res: RelayResult = { descriptions: new Map(), fresh: [], cached: 0, failed: [], durationMs: 0 }
  let budget = Math.max(0, o.maxNew ?? DEFAULT_RELAY_MAX_NEW)
  const images = contextImages(messages).reverse()
  for (const img of images) {
    const shown = (img as { name?: unknown }).name
    const name = typeof shown === 'string' && shown ? shown : path.basename(img.path)
    let data: Buffer
    try {
      data = read(img.path)
    } catch {
      continue // the path note already says it is gone
    }
    const sha = createHash('sha256').update(data).digest('hex')
    let mediaType = img.mediaType
    if (o.maxPixels && o.maxPixels > 0) {
      const f = fitImage(data, mediaType, o.maxPixels, { compact: o.compactImages })
      if (f.resized) {
        data = Buffer.from(f.data)
        mediaType = f.mediaType
      }
    }
    if (data.byteLength > MAX_IMAGE_BYTES) continue
    const hit = o.cache.get(sha, o.id)
    if (hit) {
      res.descriptions.set(img.path, hit)
      res.cached++
      continue
    }
    if (budget <= 0) continue
    budget--
    try {
      const r = await generateText({
        model: o.model,
        system: RELAY_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: `Describe this image (${name}${img.width && img.height ? `, ${img.width}×${img.height}` : ''}).` },
              { type: 'file', mediaType, filename: name, data: { type: 'data', data: data.toString('base64') } } as any,
            ],
          },
        ],
        ...(o.providerOptions ? { providerOptions: o.providerOptions } : {}),
        abortSignal: o.signal,
        maxRetries: 1,
      })
      const text = r.text.trim().slice(0, MAX_DESCRIPTION_CHARS)
      if (!text) throw new Error('empty description')
      const d = { text, model: o.id }
      o.cache.set(sha, d)
      res.descriptions.set(img.path, d)
      res.fresh.push({ path: img.path, name })
      const u = r.usage
      res.usage = { inputTokens: (res.usage?.inputTokens ?? 0) + (u?.inputTokens ?? 0), outputTokens: (res.usage?.outputTokens ?? 0) + (u?.outputTokens ?? 0) }
    } catch (e: any) {
      if (o.signal?.aborted) throw e
      res.failed.push({ path: img.path, name, error: String(e?.message ?? e).slice(0, 300) })
    }
  }
  res.durationMs = Date.now() - t0
  return res
}

/** a usable relay model id ("provider/model", "conn:<id>/<model>" or a bare model id), else undefined */
export function cleanRelayModel(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.trim()
  return m && m.length <= 200 && /^[\w.:@/+-]+$/.test(m) && !m.startsWith('/') && !m.endsWith('/') ? m : undefined
}

/** The relay saved in one settings file (default: the user's). */
export function readVisionRelay(file: string): string | undefined {
  try {
    const s = JSON.parse(readSettingsText(file))
    return cleanRelayModel(s?.vision?.relay)
  } catch {
    return undefined
  }
}

/** Save (or clear with `null`) `vision.relay` in a settings file; other keys are kept. Returns the saved value. */
export function setVisionRelay(file: string, model: string | null): string | undefined {
  let s: Record<string, any> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const vision = s.vision && typeof s.vision === 'object' && !Array.isArray(s.vision) ? { ...s.vision } : {}
  let saved: string | undefined
  if (model === null) delete vision.relay
  else {
    saved = cleanRelayModel(model)
    if (!saved) throw new Error('relay must be "provider/model" or a model id')
    vision.relay = saved
  }
  if (Object.keys(vision).length) s.vision = vision
  else delete s.vision
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return saved
}
