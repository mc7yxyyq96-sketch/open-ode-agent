import { describe, expect, it } from 'vitest'
import { MAX_ATTACHMENTS as CORE_MAX, MAX_ATTACHMENT_BYTES as CORE_BYTES } from '@ode/core'
import { admitFiles, attachSummary, canSend, chipMeta, dragHasFiles, fitWithin, isAccepted, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, pastedName, sizeLabel, toWire, type Attachment } from '../src/renderer/src/lib/attachments'

const file = (name: string, type: string, size = 1000) => ({ name, type, size })

describe('composer image attachments (BL-054a)', () => {
  it('uses the same limits as the server', () => {
    expect(MAX_ATTACHMENTS).toBe(CORE_MAX)
    expect(MAX_ATTACHMENT_BYTES).toBe(CORE_BYTES)
  })

  it('accepts the four image types only', () => {
    for (const t of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'IMAGE/PNG']) expect(isAccepted(t)).toBe(true)
    for (const t of ['image/svg+xml', 'image/heic', 'application/pdf', 'text/plain', '']) expect(isAccepted(t)).toBe(false)
  })

  it('admits images up to the limit, refuses the rest with a reason, and marks big stills for shrinking', () => {
    const r = admitFiles(0, [file('a.png', 'image/png'), file('notes.txt', 'text/plain'), file('huge.jpg', 'image/jpeg', 9_000_000), file('anim.gif', 'image/gif', 9_000_000)])
    expect(r.take).toEqual([
      { file: 0, shrink: false },
      { file: 2, shrink: true },
    ])
    expect(r.errors).toEqual(["notes.txt isn't a PNG, JPEG, GIF or WebP image", "anim.gif is larger than 4.5 MB (GIFs aren't shrunk)"])

    const full = admitFiles(5, [file('a.png', 'image/png'), file('b.png', 'image/png'), file('c.png', 'image/png')])
    expect(full.take.map((t) => t.file)).toEqual([0])
    expect(full.errors).toEqual(['At most 6 images per message; 2 left out'])
    expect(admitFiles(6, [file('a.png', 'image/png')]).take).toEqual([])
  })

  it('fits large pictures within the longest side', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2048, height: 1536 })
    expect(fitWithin(1000, 5000, 1000)).toEqual({ width: 200, height: 1000 })
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitWithin(10000, 1)).toEqual({ width: 2048, height: 1 })
  })

  it('gives pasted images readable names but keeps real file names', () => {
    expect(pastedName('image/png', 1, 'image.png')).toBe('Pasted image 1.png')
    expect(pastedName('image/jpeg', 2)).toBe('Pasted image 2.jpg')
    expect(pastedName('image/webp', 3, '')).toBe('Pasted image 3.webp')
    expect(pastedName('image/png', 4, 'design.png')).toBe('design.png')
  })

  it('describes chips and the tray', () => {
    expect(sizeLabel(500)).toBe('1 KB')
    expect(sizeLabel(220 * 1024)).toBe('220 KB')
    expect(sizeLabel(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(chipMeta({ mediaType: 'image/png', width: 1280, height: 800, bytes: 220 * 1024 })).toBe('PNG · 1280×800 · 220 KB')
    expect(chipMeta({ mediaType: 'image/jpeg', bytes: 2048 })).toBe('JPEG · 2 KB')
    const two = [{ bytes: 1024 * 1024 }, { bytes: 512 * 1024 }]
    expect(attachSummary([], true)).toBe('')
    expect(attachSummary(two, undefined)).toBe('2 images · 1.5 MB')
    expect(attachSummary([{ bytes: 2048 }], true)).toBe('1 image · 2 KB · the model sees them')
    expect(attachSummary(two, false)).toBe('2 images · 1.5 MB · text-only model: it gets the file paths, not the pictures')
  })

  it('sends name, type and data only', () => {
    const a: Attachment = { id: 'att-1', name: 'a.png', mediaType: 'image/png', bytes: 3, width: 1, height: 1, data: 'AAAA', url: 'blob:x' }
    expect(toWire([a])).toEqual([{ name: 'a.png', mediaType: 'image/png', data: 'AAAA' }])
  })

  it('only reacts to drags that carry files, and can send images without text', () => {
    expect(dragHasFiles(['Files'])).toBe(true)
    expect(dragHasFiles(['text/plain', 'text/uri-list'])).toBe(false)
    expect(dragHasFiles(undefined)).toBe(false)
    expect(canSend('', 0, false)).toBe(false)
    expect(canSend('  ', 1, false)).toBe(true)
    expect(canSend('hi', 0, false)).toBe(true)
    expect(canSend('hi', 1, true)).toBe(false)
  })
})
