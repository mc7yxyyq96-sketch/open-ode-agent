import { describe, expect, it } from 'vitest'
import { canRemoveQueuedImage, queueEditResult, queueRowLabel } from '../src/renderer/src/lib/queue'

const img = (n: string) => ({ path: `/h/.ode/attachments/s/${n}`, mediaType: 'image/png', name: n })

describe('queued messages with images (BL-054c)', () => {
  it('labels a row by its text, or by its image count when it has no text', () => {
    expect(queueRowLabel({ text: 'see  this\nplease' })).toEqual({ text: 'see this please', empty: false, images: '' })
    expect(queueRowLabel({ text: 'look', images: [img('a.png')] })).toEqual({ text: 'look', empty: false, images: '1 image' })
    expect(queueRowLabel({ text: '  ', images: [img('a.png'), img('b.png')] })).toEqual({ text: '2 images', empty: true, images: '2 images' })
  })
  it('an edit may clear the text only when images remain', () => {
    expect(queueEditResult(' new ', { text: 'old' })).toBe('new')
    expect(queueEditResult('old', { text: 'old' })).toBeNull()
    expect(queueEditResult('  ', { text: 'old' })).toBeNull()
    expect(queueEditResult('', { text: 'old', images: [img('a.png')] })).toBe('')
    expect(queueEditResult('caption', { text: '', images: [img('a.png')] })).toBe('caption')
  })
  it('removing an image never leaves an empty message', () => {
    expect(canRemoveQueuedImage({ text: 'hi', images: [img('a.png')] })).toBe(true)
    expect(canRemoveQueuedImage({ text: '', images: [img('a.png'), img('b.png')] })).toBe(true)
    expect(canRemoveQueuedImage({ text: '', images: [img('a.png')] })).toBe(false)
  })
})
