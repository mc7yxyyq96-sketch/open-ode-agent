// BL-090a: build a Windows .ico from PNG entries (used by scripts/make-icons.mjs).
/**
 * Windows .ico from PNG images (Vista+ PNG-compressed entries). `images` = [{ size, png: Buffer }],
 * size 1..256 (256 is stored as 0 in the directory, per the format).
 */
export function pngsToIco(images) {
  if (!images.length) throw new Error('no images')
  const sorted = [...images].sort((a, b) => a.size - b.size)
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(sorted.length, 4)
  const dir = Buffer.alloc(16 * sorted.length)
  let offset = 6 + dir.length
  sorted.forEach(({ size, png }, i) => {
    if (!Number.isInteger(size) || size < 1 || size > 256) throw new Error(`bad icon size ${size}`)
    if (!isPng(png)) throw new Error(`entry ${size} is not a PNG`)
    const o = i * 16
    dir.writeUInt8(size === 256 ? 0 : size, o)
    dir.writeUInt8(size === 256 ? 0 : size, o + 1)
    dir.writeUInt8(0, o + 2) // palette
    dir.writeUInt8(0, o + 3) // reserved
    dir.writeUInt16LE(1, o + 4) // colour planes
    dir.writeUInt16LE(32, o + 6) // bits per pixel
    dir.writeUInt32LE(png.length, o + 8)
    dir.writeUInt32LE(offset, o + 12)
    offset += png.length
  })
  return Buffer.concat([header, dir, ...sorted.map((i) => i.png)])
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
export const isPng = (b) => Buffer.isBuffer(b) && b.length > 24 && b.subarray(0, 8).equals(PNG_SIG)
/** Width/height from a PNG IHDR chunk. */
export const pngSize = (b) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) })
