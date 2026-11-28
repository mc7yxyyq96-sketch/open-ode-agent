import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { encodeJpeg } from './jpeg-encode'

/**
 * BL-282: shrink big screenshots before they go to a model.
 *
 * A 4K (3840×2160) or Retina screenshot sent at full size costs a vision model 2–4× the image tokens of the
 * same picture at about 2560×1440 (e.g. Qwen-VL in Ollama: about 8 100 vs 3 600 tokens), and the vision encoder's
 * time grows faster than the token count. Cloud APIs shrink such images on their side anyway (Claude to about
 * 1.15 MP, OpenAI to 2048 / 768 tiles), so a 3.7 MP cap loses nothing there and only saves upload.
 *
 * Own PNG decode → area-average downscale → PNG encode on node:zlib (no new dependency). Only 8-bit,
 * non-interlaced PNGs are resized; anything else (JPEG, GIF, WebP, 16-bit or interlaced PNG, broken files)
 * goes out unchanged. The session file and the image on disk are never changed; results are cached in memory.
 */

/** default pixel cap: 2560×1440 (about 3.7 MP) keeps chart labels readable on a 4K screenshot */
export const DEFAULT_MAX_IMAGE_PIXELS = 2560 * 1440

export interface FittedImage {
  data: Buffer
  mediaType: string
  width: number
  height: number
  /** true when the image was made smaller */
  resized: boolean
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface Decoded {
  width: number
  height: number
  /** 3 (RGB) or 4 (RGBA) */
  channels: 3 | 4
  pixels: Uint8Array
}

/** decode an 8-bit, non-interlaced PNG to RGB/RGBA; undefined for anything else */
export function decodePng(buf: Buffer): Decoded | undefined {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return undefined
  let i = 8
  let width = 0
  let height = 0
  let depth = 0
  let colorType = -1
  let interlace = 0
  let palette: Buffer | undefined
  let trns: Buffer | undefined
  const idat: Buffer[] = []
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i)
    const type = buf.toString('ascii', i + 4, i + 8)
    const data = buf.subarray(i + 8, i + 8 + len)
    if (data.length !== len) return undefined
    if (type === 'IHDR') {
      if (len < 13) return undefined
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]!
      colorType = data[9]!
      interlace = data[12]!
    } else if (type === 'PLTE') palette = data
    else if (type === 'tRNS') trns = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    i += 12 + len
  }
  if (!width || !height || depth !== 8 || interlace !== 0 || !idat.length) return undefined
  const src = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType as 0 | 2 | 3 | 4 | 6]
  if (!src || (colorType === 3 && !palette)) return undefined
  // guard against absurd sizes (a 100 MP image would need 400 MB here)
  if (width * height > 60_000_000) return undefined
  const stride = width * src
  // BL-354g-fix: deflate packs at most ~1032:1, so far too little data for the declared size is not a real picture;
  // and inflate never makes more than the rows need (a zip bomb stops there)
  const need = (stride + 1) * height
  const packed = idat.reduce((n, b) => n + b.length, 0)
  if (packed * 1032 + 64 < need) return undefined
  let raw: Buffer
  try {
    raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: need })
  } catch {
    return undefined
  }
  if (raw.length < need) return undefined
  const cur = new Uint8Array(stride)
  const prev = new Uint8Array(stride)
  const alpha = colorType === 4 || colorType === 6 || !!trns
  const channels: 3 | 4 = alpha ? 4 : 3
  const out = new Uint8Array(width * height * channels)
  for (let y = 0; y < height; y++) {
    const off = y * (stride + 1)
    const f = raw[off]!
    for (let x = 0; x < stride; x++) {
      const v = raw[off + 1 + x]!
      const a = x >= src ? cur[x - src]! : 0
      const b = prev[x]!
      const c = x >= src ? prev[x - src]! : 0
      let r: number
      switch (f) {
        case 0: r = v; break
        case 1: r = v + a; break
        case 2: r = v + b; break
        case 3: r = v + ((a + b) >> 1); break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default: return undefined
      }
      cur[x] = r & 0xff
    }
    let o = y * width * channels
    for (let x = 0; x < width; x++) {
      let R: number, G: number, B: number, A = 255
      switch (colorType) {
        case 0: R = G = B = cur[x]!; if (trns && trns.length >= 2 && cur[x] === trns.readUInt16BE(0)) A = 0; break
        case 2: R = cur[x * 3]!; G = cur[x * 3 + 1]!; B = cur[x * 3 + 2]!
          if (trns && trns.length >= 6 && R === trns.readUInt16BE(0) && G === trns.readUInt16BE(2) && B === trns.readUInt16BE(4)) A = 0
          break
        case 3: { const k = cur[x]!; R = palette![k * 3] ?? 0; G = palette![k * 3 + 1] ?? 0; B = palette![k * 3 + 2] ?? 0; if (trns && k < trns.length) A = trns[k]!; break }
        case 4: R = G = B = cur[x * 2]!; A = cur[x * 2 + 1]!; break
        default: R = cur[x * 4]!; G = cur[x * 4 + 1]!; B = cur[x * 4 + 2]!; A = cur[x * 4 + 3]!
      }
      out[o++] = R; out[o++] = G; out[o++] = B
      if (channels === 4) out[o++] = A
    }
    prev.set(cur)
  }
  return { width, height, channels, pixels: out }
}

/** source spans and weights of each output position for an area-average resample of n → m */
function spans(n: number, m: number): { from: Int32Array; count: Int32Array; weights: Float32Array; per: number } {
  const scale = n / m
  const per = Math.ceil(scale) + 1
  const from = new Int32Array(m)
  const count = new Int32Array(m)
  const weights = new Float32Array(m * per)
  for (let o = 0; o < m; o++) {
    const a = o * scale
    const b = a + scale
    const s0 = Math.floor(a)
    const s1 = Math.min(n, Math.ceil(b))
    from[o] = s0
    count[o] = s1 - s0
    for (let s = s0; s < s1; s++) weights[o * per + (s - s0)] = Math.max(0, Math.min(b, s + 1) - Math.max(a, s)) / scale
  }
  return { from, count, weights, per }
}

/** area-average (box) downscale; every source pixel counts with its covered fraction */
export function downscale(img: Decoded, nw: number, nh: number): Decoded {
  const { width: w, height: h, channels: ch, pixels } = img
  const hx = spans(w, nw)
  const vy = spans(h, nh)
  const rowOut = nw * ch
  // horizontal pass, row by row: w → nw
  const tmp = new Float32Array(rowOut * h)
  for (let y = 0; y < h; y++) {
    const srow = y * w * ch
    const drow = y * rowOut
    for (let x = 0; x < nw; x++) {
      const s0 = hx.from[x]!
      const cnt = hx.count[x]!
      const wb = x * hx.per
      const di = drow + x * ch
      for (let c = 0; c < ch; c++) {
        let v = 0
        for (let k = 0; k < cnt; k++) v += pixels[srow + (s0 + k) * ch + c]! * hx.weights[wb + k]!
        tmp[di + c] = v
      }
    }
  }
  // vertical pass: h → nh
  const out = new Uint8Array(rowOut * nh)
  const acc = new Float32Array(rowOut)
  for (let y = 0; y < nh; y++) {
    acc.fill(0)
    const s0 = vy.from[y]!
    const cnt = vy.count[y]!
    for (let k = 0; k < cnt; k++) {
      const wgt = vy.weights[y * vy.per + k]!
      if (!wgt) continue
      const srow = (s0 + k) * rowOut
      for (let i = 0; i < rowOut; i++) acc[i]! += tmp[srow + i]! * wgt
    }
    const drow = y * rowOut
    for (let i = 0; i < rowOut; i++) {
      const v = Math.round(acc[i]!)
      out[drow + i] = v < 0 ? 0 : v > 255 ? 255 : v
    }
  }
  return { width: nw, height: nh, channels: ch, pixels: out }
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(b: Buffer): number {
  let c = -1
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** encode RGB/RGBA pixels as an 8-bit PNG (per-row filter picked by the usual minimum-sum rule) */
export function encodePng(img: Decoded): Buffer {
  const { width, height, channels: ch, pixels } = img
  const stride = width * ch
  const raw = Buffer.alloc((stride + 1) * height)
  const cand = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride))
  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    const up = y ? pixels.subarray((y - 1) * stride, y * stride) : undefined
    let best = 0
    let bestSum = Infinity
    for (let f = 0; f < 5; f++) {
      const o = cand[f]!
      let sum = 0
      for (let x = 0; x < stride; x++) {
        const v = row[x]!
        const a = x >= ch ? row[x - ch]! : 0
        const b = up ? up[x]! : 0
        const c = up && x >= ch ? up[x - ch]! : 0
        let r: number
        switch (f) {
          case 0: r = v; break
          case 1: r = v - a; break
          case 2: r = v - b; break
          case 3: r = v - ((a + b) >> 1); break
          default: {
            const p = a + b - c
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
            r = v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          }
        }
        r &= 0xff
        o[x] = r
        sum += r < 128 ? r : 256 - r
      }
      if (sum < bestSum) {
        bestSum = sum
        best = f
      }
    }
    raw[y * (stride + 1)] = best
    cand[best]!.copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = ch === 4 ? 6 : 2
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))])
}

/** the size an image is shrunk to under a pixel cap (same size when it already fits or the cap is off) */
export function fitSize(width: number, height: number, maxPixels: number): { width: number; height: number } {
  if (!(maxPixels > 0) || width * height <= maxPixels) return { width, height }
  const s = Math.sqrt(maxPixels / (width * height))
  return { width: Math.max(1, Math.floor(width * s)), height: Math.max(1, Math.floor(height * s)) }
}

const cache = new Map<string, FittedImage>()
const CACHE_MAX = 24

/** BL-282b: quality of the JPEG tried for a compact upload (4:4:4, chart labels stay readable) */
export const COMPACT_JPEG_QUALITY = 90
/** a PNG that already fits is re-encoded as JPEG only from this size and when that saves at least 30 % */
const COMPACT_MIN_BYTES = 256 * 1024
const COMPACT_MIN_SAVING = 0.7

export interface FitOptions {
  /**
   * BL-282b: the image crosses a network to the model server (a self-hosted model on another machine):
   * send whichever of PNG / JPEG is smaller.
   */
  compact?: boolean
}

/**
 * The image to send for a file's bytes: a PNG over `maxPixels` comes back area-averaged down to fit,
 * everything else unchanged (`resized: false`). With `compact`, a resized picture goes out as JPEG when
 * that is smaller, and a big PNG that fits is re-encoded as JPEG when that saves at least 30 %
 * (`resized: true` then means "changed"). Same bytes + cap + options → the cached result.
 */
export function fitImage(data: Buffer, mediaType: string, maxPixels: number, o: FitOptions = {}): FittedImage {
  const same = (w = 0, h = 0): FittedImage => ({ data, mediaType, width: w, height: h, resized: false })
  const compact = !!o.compact
  if (!(maxPixels > 0) || mediaType !== 'image/png' || data.length < 33 || !data.subarray(0, 8).equals(PNG_SIG)) return same()
  const w = data.readUInt32BE(16)
  const h = data.readUInt32BE(20)
  const fits = w * h <= maxPixels
  if (fits && !(compact && data.length >= COMPACT_MIN_BYTES)) return same(w, h)
  const key = `${maxPixels}:${compact ? 'c' : ''}:${crypto.createHash('sha1').update(data).digest('hex')}`
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  let res: FittedImage
  try {
    const img = decodePng(data)
    if (!img) return same(w, h)
    if (fits) {
      const jpg = encodeJpeg(img, COMPACT_JPEG_QUALITY)
      res = jpg.length < data.length * COMPACT_MIN_SAVING ? { data: jpg, mediaType: 'image/jpeg', width: w, height: h, resized: true } : same(w, h)
    } else {
      const t = fitSize(w, h, maxPixels)
      const small = downscale(img, t.width, t.height)
      const png = encodePng(small)
      const jpg = compact ? encodeJpeg(small, COMPACT_JPEG_QUALITY) : undefined
      if (jpg && jpg.length < png.length) res = { data: jpg, mediaType: 'image/jpeg', width: t.width, height: t.height, resized: true }
      else res = png.length < data.length * 4 ? { data: png, mediaType: 'image/png', width: t.width, height: t.height, resized: true } : same(w, h)
    }
  } catch {
    return same(w, h)
  }
  cache.set(key, res)
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
  return res
}
