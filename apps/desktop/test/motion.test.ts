import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import { collapseFrames, collapseMs, markFresh, motionMs, trackChunks, type HNode } from '../src/renderer/src/lib/motion'
import { chromeArg, chromeKind, parseChromeArg, titleBarOverlay, windowChrome, HEADER_H } from '../src/main/chrome'

const hast = (md: string): HNode => {
  const p = unified().use(remarkParse).use(remarkGfm).use(remarkRehype)
  return p.runSync(p.parse(md)) as unknown as HNode
}
/** Flatten to a string where fresh chunks are shown as [N:text]. */
const show = (n: HNode): string => {
  if (n.type === 'text') return (n as any).value
  const kids = ((n as any).children ?? []) as HNode[]
  const tag = (n as any).tagName as string | undefined
  if (tag?.startsWith('fresh-')) return `[${tag.slice(6)}:${kids.map(show).join('')}]`
  return kids.map(show).join('')
}

describe('markFresh (streaming fade)', () => {
  it('wraps only text after the cut, keyed by chunk start', () => {
    const t = hast('Hello brave new world')
    expect(markFresh(t, [12])).toBe(1)
    expect(show(t)).toBe('Hello brave [12:new world]')
  })
  it('splits several chunks inside one text node', () => {
    const t = hast('one two three four')
    markFresh(t, [8, 4])
    expect(show(t)).toBe('one [4:two ][8:three four]')
  })
  it('keeps the chunk key stable when more text arrives later', () => {
    const a = hast('one two')
    markFresh(a, [4])
    const b = hast('one two three')
    markFresh(b, [4, 8])
    expect(show(a)).toBe('one [4:two]')
    expect(show(b)).toBe('one [4:two ][8:three]')
  })
  it('clamps the key to the node start for a block that starts after the cut', () => {
    const t = hast('First para.\n\nSecond')
    markFresh(t, [5])
    expect(show(t)).toBe('First[5: para.]\n[13:Second]')
  })
  it('does not touch code blocks, structural whitespace or text before the first cut', () => {
    const md = 'Intro\n\n```js\nconst a = 1\n```\n\n- item one\n- item two'
    const t = hast(md)
    markFresh(t, [md.indexOf('item two')])
    const out = show(t)
    expect(out).toContain('const a = 1')
    expect(out).not.toMatch(/\[\d+:const/)
    expect(out).toContain(`[${md.indexOf('item two')}:item two]`)
    expect(out).toContain('item one')
    expect(out).not.toMatch(/\[\d+:item one/)
  })
  it('wraps inline formatting text and table cells', () => {
    const md = 'Use **bold** here\n\n| a | b |\n| - | - |\n| c | d |'
    const t = hast(md)
    markFresh(t, [md.indexOf('| c')])
    const out = show(t)
    expect(out).toMatch(/\[\d+:c\]/)
    expect(out).toMatch(/\[\d+:d\]/)
    expect(out).not.toMatch(/\[\d+:bold/)
  })
  it('wraps misaligned text (entities) whole only when it starts in the fresh region', () => {
    const md = 'a &amp; b\n\nc &amp; d'
    const t = hast(md)
    markFresh(t, [3])
    expect(show(t)).toBe('a & b\n[11:c & d]')
  })
  it('is a no-op without cuts', () => {
    const t = hast('text')
    expect(markFresh(t, [])).toBe(0)
    expect(markFresh(t, [Number.NaN, -1])).toBe(0)
    expect(show(t)).toBe('text')
  })
})

describe('trackChunks', () => {
  it('records a boundary when the text grows and drops old ones', () => {
    let h = trackChunks([], 0, 5, 1000)
    expect(h).toEqual([{ at: 0, t: 1000 }])
    h = trackChunks(h, 5, 9, 1050)
    expect(h.map((c) => c.at)).toEqual([0, 5])
    h = trackChunks(h, 9, 14, 1200)
    expect(h.map((c) => c.at)).toEqual([5, 9])
  })
  it('does not duplicate a boundary on a re-render without new text', () => {
    const h = trackChunks([{ at: 3, t: 0 }], 6, 6, 10)
    expect(h).toEqual([{ at: 3, t: 0 }])
  })
  it('resets when the text shrinks (replaced)', () => {
    expect(trackChunks([{ at: 3, t: 0 }], 10, 4, 10)).toEqual([])
  })
})

describe('motion timing', () => {
  it('disables animation under reduced motion', () => {
    expect(motionMs(180, true)).toBe(0)
    expect(motionMs(180, false)).toBe(180)
    expect(collapseMs(1000, true)).toBe(0)
  })
  it('scales expand duration with height, capped at 260ms', () => {
    expect(collapseMs(100, false)).toBe(180)
    expect(collapseMs(640, false)).toBe(220)
    expect(collapseMs(5000, false)).toBe(260)
  })
  it('builds height + opacity keyframes', () => {
    expect(collapseFrames(0, 120.4)).toEqual([
      { height: '0px', opacity: 0 },
      { height: '120px', opacity: 1 },
    ])
    expect(collapseFrames(80, 0)[1]).toEqual({ height: '0px', opacity: 0 })
  })
})

describe('window chrome', () => {
  it('maps platforms and honors a valid override', () => {
    expect(chromeKind('darwin')).toBe('mac')
    expect(chromeKind('win32')).toBe('windows')
    expect(chromeKind('linux')).toBe('linux')
    expect(chromeKind('linux', 'mac')).toBe('mac')
    expect(chromeKind('darwin', 'bogus')).toBe('mac')
  })
  it('uses inset traffic lights on mac, overlay controls on windows, the system frame on linux', () => {
    const mac = windowChrome('mac', true)
    expect(mac.titleBarStyle).toBe('hiddenInset')
    expect(mac.trafficLightPosition!.y * 2 + 16).toBe(HEADER_H)
    const win = windowChrome('windows', false)
    expect(win.titleBarStyle).toBe('hidden')
    expect(win.titleBarOverlay).toEqual(titleBarOverlay(false))
    expect(titleBarOverlay(true).color).toBe('#0d0e11')
    expect(titleBarOverlay(true).height).toBe(HEADER_H - 1)
    expect(windowChrome('linux', true)).toEqual({})
  })
  it('round-trips the renderer flag', () => {
    expect(parseChromeArg(['electron', chromeArg('windows')])).toBe('windows')
    expect(parseChromeArg(['--agent-chrome=evil'])).toBeUndefined()
    expect(parseChromeArg([])).toBeUndefined()
  })
})
