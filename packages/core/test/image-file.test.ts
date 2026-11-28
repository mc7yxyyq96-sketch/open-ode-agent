import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AttachmentError, MAX_ATTACHMENT_BYTES, readImageFile } from '../src'

// enough of a PNG for type sniffing (signature + IHDR start)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2])

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-imgfile-'))
}

describe('BL-105 readImageFile', () => {
  it('reads a relative path against cwd and a ~/ path against home, sniffing the type from the bytes', () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'shots'))
    fs.writeFileSync(path.join(dir, 'shots', 'a.png'), PNG)
    fs.writeFileSync(path.join(dir, 'photo.dat'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))
    const a = readImageFile('shots/a.png', { cwd: dir })
    expect(a).toMatchObject({ name: 'a.png', mediaType: 'image/png', path: path.join(dir, 'shots', 'a.png') })
    expect(a.bytes.equals(PNG)).toBe(true)
    // the name doesn't decide the type
    expect(readImageFile('~/photo.dat', { cwd: '/', home: dir }).mediaType).toBe('image/jpeg')
  })

  it('explains what is wrong: missing, folder, empty, not an image, too big', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'empty.png'), '')
    fs.writeFileSync(path.join(dir, 'notes.png'), 'hello')
    const big = path.join(dir, 'big.png')
    fs.writeFileSync(big, Buffer.concat([PNG, Buffer.alloc(MAX_ATTACHMENT_BYTES)]))
    const err = (f: string) => {
      try {
        readImageFile(f, { cwd: dir })
      } catch (e) {
        expect(e).toBeInstanceOf(AttachmentError)
        return (e as Error).message
      }
      return 'no error'
    }
    expect(err('nope.png')).toBe('nope.png: no such file')
    expect(err('.')).toBe('. is a folder, not an image')
    expect(err('empty.png')).toBe('empty.png is empty')
    expect(err('notes.png')).toBe('notes.png is not a PNG, JPEG, GIF or WebP image')
    expect(err('big.png')).toMatch(/^big\.png is larger than 4\.5 MB$/)
    expect(err('  ')).toBe('no file given')
  })
})
