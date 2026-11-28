/**
 * BL-354g: a small baseline JPEG decoder of our own (clean-room, from the JPEG spec, ITU T.81), so a big photo sent
 * on a chat channel can be made smaller for the bot instead of being left as a file it never looks at.
 *
 * Covers what phone cameras and most apps write: baseline / extended Huffman (SOF0 / SOF1), 8-bit, 1 (grey) or
 * 3 (YCbCr) components, any sampling (4:4:4, 4:2:2, 4:2:0 …), restart markers, and the EXIF orientation tag.
 * Not covered (→ undefined, the caller keeps the file as it is): progressive / arithmetic / lossless / 12-bit,
 * CMYK / 4 components, broken data.
 *
 * `scale` (1, 2, 4 or 8) decodes straight to 1/scale of the size with a reduced inverse DCT (only the low
 * frequencies of each block), which is both faster and a proper low-pass filter for shrinking.
 */

/**
 * BL-354g-fix: the most pixels a picture may declare before anything is allocated for it. A channel picture comes
 * from someone outside; a few-KB file can claim 65535×65535 (4.3 G pixels = 13 GB of RGB). 100 MP covers every
 * phone camera (the biggest write ~50 MP); anything above is refused from the header alone.
 */
export const MAX_PICTURE_PIXELS = 100_000_000

export interface DecodedJpeg {
  width: number
  height: number
  channels: 3
  pixels: Uint8Array
  /** EXIF orientation 1–8 (1 = as stored) — not applied here */
  orientation: number
}

/** size + orientation without decoding (undefined when not a JPEG we can read) */
export interface JpegInfo {
  width: number
  height: number
  progressive: boolean
  components: number
  orientation: number
}

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29,
  22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
])

interface Huff {
  /** 9-bit lookahead: (length << 8) | value, 0 = longer code */
  fast: Uint16Array
  maxcode: Int32Array
  valptr: Int32Array
  mincode: Int32Array
  values: Uint8Array
}

function buildHuff(counts: Uint8Array, values: Uint8Array): Huff {
  const fast = new Uint16Array(512)
  const maxcode = new Int32Array(18).fill(-1)
  const valptr = new Int32Array(17)
  const mincode = new Int32Array(17)
  let code = 0
  let k = 0
  let total = 0
  for (const c of counts) total += c
  if (total > 256 || values.length < total) throw new Error('bad huffman table')
  for (let len = 1; len <= 16; len++) {
    const n = counts[len - 1]!
    if (code + n > 1 << len) throw new Error('bad huffman table') // more codes than this length can hold
    valptr[len] = k
    mincode[len] = code
    for (let i = 0; i < n; i++) {
      if (len <= 9) {
        const shift = 9 - len
        const base = code << shift
        for (let j = 0; j < 1 << shift; j++) fast[base + j] = (len << 8) | values[k]!
      }
      code++
      k++
    }
    maxcode[len] = n ? code - 1 : -1
    code <<= 1
  }
  maxcode[17] = 0x7fffffff
  return { fast, maxcode, valptr, mincode, values }
}

class Bits {
  pos: number
  buf = 0
  n = 0
  marker = false
  /** zero bytes made up past the end of the data (no marker met): more than the unread bits = the file was cut short */
  overrun = 0
  private rst = 0
  constructor(
    private d: Uint8Array,
    start: number,
  ) {
    this.pos = start
  }
  private fill() {
    while (this.n <= 24) {
      let b = 0
      if (!this.marker && this.pos >= this.d.length) this.overrun++ // a zero byte made up past the end
      if (!this.marker && this.pos < this.d.length) {
        b = this.d[this.pos]!
        if (b === 0xff) {
          const nx = this.d[this.pos + 1]
          if (nx === 0x00) this.pos += 2
          else {
            this.marker = true // a marker (RSTn / EOI): feed zeros until the caller resets
            b = 0
          }
        } else this.pos++
      }
      this.buf = ((this.buf << 8) | b) >>> 0
      this.n += 8
    }
  }
  peek(k: number): number {
    if (this.n < k) this.fill()
    return (this.buf >>> (this.n - k)) & ((1 << k) - 1)
  }
  skip(k: number) {
    this.n -= k
  }
  bit(): number {
    const v = this.peek(1)
    this.n--
    return v
  }
  get(k: number): number {
    if (!k) return 0
    const v = this.peek(k)
    this.n -= k
    return v
  }
  decode(h: Huff): number {
    const look = h.fast[this.peek(9)]!
    if (look) {
      this.n -= look >> 8
      return look & 0xff
    }
    let code = this.get(9)
    let len = 9
    while (code > h.maxcode[len]!) {
      code = (code << 1) | this.bit()
      if (++len > 16) throw new Error('bad huffman code')
    }
    return h.values[h.valptr[len]! + code - h.mincode[len]!]!
  }
  /** after a restart interval: drop the partial byte and step over the RSTn marker, which must be the next one */
  restart() {
    this.n = 0
    this.buf = 0
    this.marker = false
    const want = 0xd0 + (this.rst++ % 8)
    if (this.d[this.pos] !== 0xff || this.d[this.pos + 1] !== want) throw new Error('restart marker out of place')
    this.pos += 2
  }
}

const extend = (v: number, t: number) => (t && v < 1 << (t - 1) ? v - (1 << t) + 1 : v)

/** EXIF orientation from an APP1 segment (1 when absent / unreadable) */
function exifOrientation(d: Uint8Array, start: number, end: number): number {
  if (end - start < 14 || String.fromCharCode(...d.subarray(start, start + 4)) !== 'Exif') return 1
  const t = start + 6
  const le = d[t] === 0x49
  const u16 = (o: number) => (le ? d[o]! | (d[o + 1]! << 8) : (d[o]! << 8) | d[o + 1]!)
  const u32 = (o: number) => (le ? (d[o]! | (d[o + 1]! << 8) | (d[o + 2]! << 16)) + d[o + 3]! * 2 ** 24 : d[o]! * 2 ** 24 + ((d[o + 1]! << 16) | (d[o + 2]! << 8) | d[o + 3]!))
  const ifd = t + u32(t + 4)
  if (ifd + 2 > end) return 1
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12
    if (e + 12 > end) break
    if (u16(e) === 0x0112) {
      const v = u16(e + 8)
      return v >= 1 && v <= 8 ? v : 1
    }
  }
  return 1
}

/** walk the header: size, kind, orientation (no pixel work) */
export function jpegInfo(data: Uint8Array): JpegInfo | undefined {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return undefined
  let i = 2
  let orientation = 1
  while (i + 4 <= data.length) {
    if (data[i] !== 0xff) return undefined
    const m = data[i + 1]!
    if (m === 0xff) {
      i++
      continue
    }
    const len = (data[i + 2]! << 8) | data[i + 3]!
    if (m === 0xe1) orientation = exifOrientation(data, i + 4, i + 2 + len)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { height: (data[i + 5]! << 8) | data[i + 6]!, width: (data[i + 7]! << 8) | data[i + 8]!, components: data[i + 9]!, progressive: m === 0xc2 || m === 0xc6 || m === 0xca || m === 0xce || (m !== 0xc0 && m !== 0xc1), orientation }
    }
    if (m === 0xda || m === 0xd9) return undefined
    i += 2 + len
  }
  return undefined
}

interface Comp {
  id: number
  h: number
  v: number
  tq: number
  td: number
  ta: number
  /** blocks across / down in this component's plane (whole MCUs) */
  bw: number
  bh: number
  /** decoded plane at the output scale */
  plane: Uint8Array
  pw: number
  pred: number
}

/** cos table for an N-point reduced IDCT: cosN[x * N + u] = C(u) cos((2x+1)uπ / 2N) */
const cosTables = new Map<number, Float32Array>()
function cosTable(n: number): Float32Array {
  let t = cosTables.get(n)
  if (!t) {
    t = new Float32Array(n * n)
    for (let x = 0; x < n; x++) for (let u = 0; u < n; u++) t[x * n + u] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n))
    cosTables.set(n, t)
  }
  return t
}

/**
 * Decode a baseline JPEG to RGB at 1/scale of its size (scale 1, 2, 4 or 8). Undefined for anything this decoder
 * does not cover (see the top of the file) — never throws.
 */
export function decodeJpeg(data: Uint8Array, scale: 1 | 2 | 4 | 8 = 1): DecodedJpeg | undefined {
  try {
    return decode(data, scale)
  } catch {
    return undefined
  }
}

function decode(d: Uint8Array, scale: number): DecodedJpeg | undefined {
  if (d[0] !== 0xff || d[1] !== 0xd8) return undefined
  const N = 8 / scale
  const qt: Int32Array[] = []
  const dcT: Huff[] = []
  const acT: Huff[] = []
  let comps: Comp[] = []
  let width = 0
  let height = 0
  let hmax = 1
  let vmax = 1
  let ri = 0
  let orientation = 1
  let adobe = -1
  let i = 2
  for (;;) {
    if (i + 4 > d.length) return undefined
    if (d[i] !== 0xff) return undefined
    const m = d[i + 1]!
    if (m === 0xff) {
      i++
      continue
    }
    if (m === 0xd9) return undefined // EOI before any scan
    const len = (d[i + 2]! << 8) | d[i + 3]!
    const s = i + 4
    const e = i + 2 + len
    if (e > d.length) return undefined
    if (m === 0xdb) {
      let p = s
      while (p < e) {
        const pq = d[p]! >> 4
        const tq = d[p]! & 15
        p++
        const q = new Int32Array(64)
        for (let k = 0; k < 64; k++) {
          q[ZIGZAG[k]!] = pq ? (d[p]! << 8) | d[p + 1]! : d[p]!
          p += pq ? 2 : 1
        }
        qt[tq] = q
      }
    } else if (m === 0xc4) {
      let p = s
      while (p < e) {
        const tc = d[p]! >> 4
        const th = d[p]! & 15
        const counts = d.subarray(p + 1, p + 17)
        let total = 0
        for (const c of counts) total += c
        const h = buildHuff(counts, d.subarray(p + 17, p + 17 + total))
        if (tc === 0) dcT[th] = h
        else acT[th] = h
        p += 17 + total
      }
    } else if (m === 0xdd) {
      ri = (d[s]! << 8) | d[s + 1]!
    } else if (m === 0xe1) {
      orientation = exifOrientation(d, s, e)
    } else if (m === 0xee) {
      if (String.fromCharCode(...d.subarray(s, s + 5)) === 'Adobe') adobe = d[s + 11] ?? -1
    } else if (m === 0xc0 || m === 0xc1) {
      if (d[s] !== 8) return undefined
      height = (d[s + 1]! << 8) | d[s + 2]!
      width = (d[s + 3]! << 8) | d[s + 4]!
      const nc = d[s + 5]!
      if (!width || !height || (nc !== 1 && nc !== 3)) return undefined
      if (width * height > MAX_PICTURE_PIXELS) return undefined // before any buffer is made
      comps = []
      for (let c = 0; c < nc; c++) {
        const o = s + 6 + c * 3
        comps.push({ id: d[o]!, h: d[o + 1]! >> 4 || 1, v: d[o + 1]! & 15 || 1, tq: d[o + 2]!, td: 0, ta: 0, bw: 0, bh: 0, plane: new Uint8Array(0), pw: 0, pred: 0 })
      }
      hmax = Math.max(...comps.map((c) => c.h))
      vmax = Math.max(...comps.map((c) => c.v))
    } else if (m >= 0xc2 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return undefined // progressive, lossless, arithmetic, hierarchical
    } else if (m === 0xda) {
      if (!comps.length) return undefined
      const ns = d[s]!
      if (ns !== comps.length) return undefined // non-interleaved multi-scan baseline: rare, not covered
      for (let k = 0; k < ns; k++) {
        const c = comps.find((x) => x.id === d[s + 1 + k * 2])
        if (!c) return undefined
        c.td = d[s + 2 + k * 2]! >> 4
        c.ta = d[s + 2 + k * 2]! & 15
      }
      const mcux = Math.ceil(width / (8 * hmax))
      const mcuy = Math.ceil(height / (8 * vmax))
      // every block costs at least 2 bits (a DC code + end of block): a file far too small for its declared size is
      // not a real picture (and would only make us decode millions of empty blocks)
      const blocks = mcux * mcuy * comps.reduce((n, c) => n + c.h * c.v, 0)
      if (blocks / 4 > d.length - e) return undefined
      for (const c of comps) {
        if (c.h > 4 || c.v > 4) return undefined
        c.bw = mcux * c.h
        c.bh = mcuy * c.v
        c.pw = c.bw * N
        c.plane = new Uint8Array(c.pw * c.bh * N)
        if (!qt[c.tq] || !dcT[c.td] || !acT[c.ta]) return undefined
      }
      scan(d, e, comps, mcux, mcuy, ri, qt, dcT, acT, N)
      return toRgb(comps, width, height, hmax, vmax, N, orientation, adobe)
    }
    i = e
  }
}

function scan(d: Uint8Array, start: number, comps: Comp[], mcux: number, mcuy: number, ri: number, qt: Int32Array[], dcT: Huff[], acT: Huff[], N: number) {
  const bits = new Bits(d, start)
  const coef = new Float32Array(64)
  const tmp = new Float32Array(8 * N)
  const cosN = cosTable(N)
  const block = (c: Comp, bx: number, by: number) => {
    coef.fill(0)
    const q = qt[c.tq]!
    const t = bits.decode(dcT[c.td]!)
    c.pred += extend(bits.get(t), t)
    coef[0] = c.pred * q[0]!
    const ac = acT[c.ta]!
    for (let k = 1; k < 64; ) {
      const rs = bits.decode(ac)
      const r = rs >> 4
      const sz = rs & 15
      if (!sz) {
        if (r !== 15) break
        k += 16
        continue
      }
      k += r
      if (k > 63) break
      const z = ZIGZAG[k]!
      coef[z] = extend(bits.get(sz), sz) * q[z]!
      k++
    }
    // reduced IDCT on the top-left N×N coefficients: rows, then columns
    for (let v = 0; v < N; v++)
      for (let x = 0; x < N; x++) {
        let sum = 0
        for (let u = 0; u < N; u++) sum += cosN[x * N + u]! * coef[v * 8 + u]!
        tmp[v * N + x] = sum
      }
    const base = by * N * c.pw + bx * N
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let sum = 0
        for (let v = 0; v < N; v++) sum += cosN[y * N + v]! * tmp[v * N + x]!
        const val = Math.round(sum / 4 + 128)
        c.plane[base + y * c.pw + x] = val < 0 ? 0 : val > 255 ? 255 : val
      }
  }
  let todo = ri
  // a grey image is one block per MCU, so the same loop covers it
  for (let my = 0; my < mcuy; my++)
    for (let mx = 0; mx < mcux; mx++) {
      if (ri && todo === 0) {
        bits.restart()
        for (const c of comps) c.pred = 0
        todo = ri
      }
      for (const c of comps) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) block(c, mx * c.h + h, my * c.v + v)
      if (ri) todo--
    }
  if (bits.overrun * 8 > bits.n) throw new Error('cut short')
}

function toRgb(comps: Comp[], width: number, height: number, hmax: number, vmax: number, N: number, orientation: number, adobe: number): DecodedJpeg {
  const w = Math.ceil((width * N) / 8)
  const h = Math.ceil((height * N) / 8)
  const out = new Uint8Array(w * h * 3)
  if (comps.length === 1) {
    const c = comps[0]!
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const g = c.plane[y * c.pw + x]!
        const o = (y * w + x) * 3
        out[o] = out[o + 1] = out[o + 2] = g
      }
    return { width: w, height: h, channels: 3, pixels: out, orientation }
  }
  const [Y, Cb, Cr] = comps as [Comp, Comp, Comp]
  const rgbAsIs = adobe === 0 // Adobe transform 0 with 3 components = RGB, not YCbCr
  const sx = (c: Comp) => c.h / hmax
  const sy = (c: Comp) => c.v / vmax
  for (let y = 0; y < h; y++) {
    const yy = Math.floor(y * sy(Y)) * Y.pw
    const yb = Math.floor(y * sy(Cb)) * Cb.pw
    const yr = Math.floor(y * sy(Cr)) * Cr.pw
    for (let x = 0; x < w; x++) {
      const a = Y.plane[yy + Math.floor(x * sx(Y))]!
      const b = Cb.plane[yb + Math.floor(x * sx(Cb))]!
      const r = Cr.plane[yr + Math.floor(x * sx(Cr))]!
      const o = (y * w + x) * 3
      if (rgbAsIs) {
        out[o] = a
        out[o + 1] = b
        out[o + 2] = r
        continue
      }
      const cb = b - 128
      const cr = r - 128
      const R = a + 1.402 * cr
      const G = a - 0.344136 * cb - 0.714136 * cr
      const B = a + 1.772 * cb
      out[o] = R < 0 ? 0 : R > 255 ? 255 : R + 0.5
      out[o + 1] = G < 0 ? 0 : G > 255 ? 255 : G + 0.5
      out[o + 2] = B < 0 ? 0 : B > 255 ? 255 : B + 0.5
    }
  }
  return { width: w, height: h, channels: 3, pixels: out, orientation }
}
