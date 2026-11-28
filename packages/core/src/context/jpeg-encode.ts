/**
 * BL-282b: a small baseline JPEG encoder (4:4:4, standard Annex K Huffman tables, no dependency).
 * Screenshots sent to a self-hosted model on another machine go out as JPEG when that is smaller than
 * PNG: photos and gradients shrink 3–10×; 4:4:4 at quality 90 keeps chart labels and thin lines readable.
 * Transparent pixels are put on white (JPEG has no alpha).
 */

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29,
  22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]
const Q_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
]
const Q_CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
]
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d]
const AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42,
  0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35,
  0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67,
  0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98,
  0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7,
  0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4,
  0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
]
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77]
const AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1,
  0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a,
  0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66,
  0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96,
  0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4,
  0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
]

interface Huff {
  code: Uint16Array
  size: Uint8Array
}
function huffTable(bits: number[], values: number[]): Huff {
  const code = new Uint16Array(256)
  const size = new Uint8Array(256)
  let c = 0
  let k = 0
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]!; i++) {
      const v = values[k++]!
      code[v] = c++
      size[v] = len
    }
    c <<= 1
  }
  return { code, size }
}
const H_DC_L = huffTable(DC_LUMA_BITS, DC_VALUES)
const H_AC_L = huffTable(AC_LUMA_BITS, AC_LUMA_VALUES)
const H_DC_C = huffTable(DC_CHROMA_BITS, DC_VALUES)
const H_AC_C = huffTable(AC_CHROMA_BITS, AC_CHROMA_VALUES)

function scaledQuant(base: number[], quality: number): number[] {
  const q = Math.min(100, Math.max(1, Math.round(quality)))
  const s = q < 50 ? 5000 / q : 200 - q * 2
  return base.map((v) => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100))))
}

/** cos table for the 8-point DCT: C[u*8+x] = c(u) * cos((2x+1)uπ/16) / 2 */
const COS = new Float64Array(64)
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) / 2

class BitWriter {
  private buf: Uint8Array
  private n = 0
  private acc = 0
  private bits = 0
  constructor(cap: number) {
    this.buf = new Uint8Array(Math.max(1024, cap))
  }
  private byte(b: number) {
    if (this.n + 2 > this.buf.length) {
      const nb = new Uint8Array(this.buf.length * 2)
      nb.set(this.buf)
      this.buf = nb
    }
    this.buf[this.n++] = b
    if (b === 0xff) this.buf[this.n++] = 0
  }
  put(code: number, len: number) {
    this.acc = (this.acc << len) | (code & ((1 << len) - 1))
    this.bits += len
    while (this.bits >= 8) {
      this.bits -= 8
      this.byte((this.acc >>> this.bits) & 0xff)
    }
    this.acc &= (1 << this.bits) - 1
  }
  finish(): Uint8Array {
    if (this.bits > 0) this.put(0x7f, 8 - this.bits) // pad with 1s
    return this.buf.subarray(0, this.n)
  }
}

const category = (v: number): number => {
  let a = v < 0 ? -v : v
  let n = 0
  while (a) {
    n++
    a >>= 1
  }
  return n
}

export interface JpegInput {
  width: number
  height: number
  channels: 3 | 4
  pixels: Uint8Array
}

/** encode RGB/RGBA pixels as a baseline JPEG (quality 1–100, default 90) */
export function encodeJpeg(img: JpegInput, quality = 90): Buffer {
  const { width: w, height: h, channels: ch, pixels: px } = img
  const ql = scaledQuant(Q_LUMA, quality)
  const qc = scaledQuant(Q_CHROMA, quality)
  // quantization divisors in natural order
  const dl = new Float64Array(64)
  const dc = new Float64Array(64)
  for (let i = 0; i < 64; i++) {
    dl[ZIGZAG[i]!] = ql[i]!
    dc[ZIGZAG[i]!] = qc[i]!
  }
  const out = new BitWriter((w * h) / 4)
  const Y = new Float64Array(64)
  const Cb = new Float64Array(64)
  const Cr = new Float64Array(64)
  const tmp = new Float64Array(64)
  const coef = new Int32Array(64)
  let pY = 0
  let pCb = 0
  let pCr = 0

  const block = (src: Float64Array, div: Float64Array, prev: number, hdc: Huff, hac: Huff): number => {
    // rows then columns
    for (let y = 0; y < 8; y++)
      for (let u = 0; u < 8; u++) {
        let s = 0
        for (let x = 0; x < 8; x++) s += COS[u * 8 + x]! * src[y * 8 + x]!
        tmp[y * 8 + u] = s
      }
    for (let u = 0; u < 8; u++)
      for (let v = 0; v < 8; v++) {
        let s = 0
        for (let y = 0; y < 8; y++) s += COS[v * 8 + y]! * tmp[y * 8 + u]!
        coef[v * 8 + u] = Math.round(s / div[v * 8 + u]!)
      }
    const d = coef[0]! - prev
    const cat = category(d)
    out.put(hdc.code[cat]!, hdc.size[cat]!)
    if (cat) out.put(d < 0 ? d + (1 << cat) - 1 : d, cat)
    let run = 0
    for (let i = 1; i < 64; i++) {
      const v = coef[ZIGZAG[i]!]!
      if (v === 0) {
        run++
        continue
      }
      while (run > 15) {
        out.put(hac.code[0xf0]!, hac.size[0xf0]!)
        run -= 16
      }
      const c = category(v)
      const sym = (run << 4) | c
      out.put(hac.code[sym]!, hac.size[sym]!)
      out.put(v < 0 ? v + (1 << c) - 1 : v, c)
      run = 0
    }
    if (run) out.put(hac.code[0]!, hac.size[0]!)
    return coef[0]!
  }

  for (let by = 0; by < h; by += 8)
    for (let bx = 0; bx < w; bx += 8) {
      for (let y = 0; y < 8; y++) {
        const sy = Math.min(h - 1, by + y)
        for (let x = 0; x < 8; x++) {
          const sx = Math.min(w - 1, bx + x)
          const o = (sy * w + sx) * ch
          let r = px[o]!
          let g = px[o + 1]!
          let b = px[o + 2]!
          if (ch === 4) {
            const a = px[o + 3]!
            if (a < 255) {
              r = (r * a + 255 * (255 - a)) / 255
              g = (g * a + 255 * (255 - a)) / 255
              b = (b * a + 255 * (255 - a)) / 255
            }
          }
          const k = y * 8 + x
          Y[k] = 0.299 * r + 0.587 * g + 0.114 * b - 128
          Cb[k] = -0.168736 * r - 0.331264 * g + 0.5 * b
          Cr[k] = 0.5 * r - 0.418688 * g - 0.081312 * b
        }
      }
      pY = block(Y, dl, pY, H_DC_L, H_AC_L)
      pCb = block(Cb, dc, pCb, H_DC_C, H_AC_C)
      pCr = block(Cr, dc, pCr, H_DC_C, H_AC_C)
    }
  const scan = out.finish()

  const parts: number[] = []
  const u16 = (v: number) => parts.push((v >> 8) & 0xff, v & 0xff)
  parts.push(0xff, 0xd8)
  // APP0 JFIF
  parts.push(0xff, 0xe0)
  u16(16)
  parts.push(0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0)
  // DQT
  parts.push(0xff, 0xdb)
  u16(2 + 65 * 2)
  parts.push(0, ...ql, 1, ...qc)
  // SOF0
  parts.push(0xff, 0xc0)
  u16(17)
  parts.push(8)
  u16(h)
  u16(w)
  parts.push(3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1)
  // DHT
  const dht = (cls: number, bits: number[], values: number[]) => {
    parts.push(0xff, 0xc4)
    u16(2 + 1 + 16 + values.length)
    parts.push(cls, ...bits, ...values)
  }
  dht(0x00, DC_LUMA_BITS, DC_VALUES)
  dht(0x10, AC_LUMA_BITS, AC_LUMA_VALUES)
  dht(0x01, DC_CHROMA_BITS, DC_VALUES)
  dht(0x11, AC_CHROMA_BITS, AC_CHROMA_VALUES)
  // SOS
  parts.push(0xff, 0xda)
  u16(12)
  parts.push(3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0)
  return Buffer.concat([Buffer.from(parts), Buffer.from(scan), Buffer.from([0xff, 0xd9])])
}
