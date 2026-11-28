// Streaming answers keep their blocks: a Markdown table (or code block) that is still growing is the same DOM
// node from its first paint to the last chunk, and never flips between a paragraph and a table (user report:
// card tables "flicker wildly" while the reply streams).
// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Md } from '../src/renderer/src/ui/Code'
import { holdStreamingTail } from '../src/renderer/src/lib/md-stream'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}
afterEach(() => {
  document.body.innerHTML = ''
})

export const ANSWER = [
  '修好了，`.121` 的模型和数据都能用了。',
  '',
  '**现在的状态**',
  '',
  '| 项 | 修前 | 修后 |',
  '| --- | --- | --- |',
  '| 发送速率 | 6.0 Mbit/s | **1200.9 Mbit/s** |',
  '| Mac → `.121` 延迟 | 60–140 ms（抖动 30+） | **4.3 ms**（抖动 0.5） |',
  '| 10 次 ping 丢包 | 断断续续 | **0%** |',
  '',
  '```bash',
  'sudo nmcli device disconnect wlP9s9 && sleep 2',
  'sudo nmcli device connect wlP9s9',
  '```',
  '',
  '`.122` 也是同款 mt7925e，省电同样开着。',
].join('\n')

type Stats = { tables: number; tableGone: number; codeblocks: number; paints: number; tablePara: number }

/** stream `full` in `step`-char chunks through <Md live>, counting distinct table/code DOM nodes */
export function streamStats(full: string, step = 3): Stats {
  const host = document.createElement('div')
  document.body.appendChild(host)
  let root!: Root
  act(() => {
    root = createRoot(host)
  })
  const tables = new Set<Element>()
  const codes = new Set<Element>()
  let tableGone = 0
  let tablePara = 0
  let had = false
  let paints = 0
  const paint = (text: string, live: boolean) => {
    act(() => root.render(createElement(Md, { text, live, widgets: true })))
    paints++
    const tw = host.querySelector('.table-wrap')
    if (tw) tables.add(tw)
    else if (had) tableGone++
    had = had || !!tw
    // a header row shown as a plain paragraph ("| 项 | 修前 |") before it turns into a table
    for (const p of host.querySelectorAll('p')) if (/^\s*\|/.test(p.textContent ?? '')) tablePara++
    const cb = host.querySelector('.codeblock')
    if (cb) codes.add(cb)
  }
  for (let i = step; i < full.length + step; i += step) paint(full.slice(0, Math.min(i, full.length)), true)
  paint(full, false)
  act(() => root.unmount())
  return { tables: tables.size, tableGone, codeblocks: codes.size, paints, tablePara }
}

describe('streaming Markdown keeps blocks mounted', () => {
  it('a table streamed chunk by chunk is one DOM node from first paint to the end', () => {
    const s = streamStats(ANSWER, 3)
    expect(s.tables).toBe(1)
    expect(s.tableGone).toBe(0)
    expect(s.tablePara).toBe(0)
  })
  it('a code block streamed chunk by chunk is one DOM node too', () => {
    expect(streamStats(ANSWER, 2).codeblocks).toBe(1)
  })
  it('single-character chunks never flip the table', () => {
    const s = streamStats(ANSWER, 1)
    expect(s.tables).toBe(1)
    expect(s.tableGone + s.tablePara).toBe(0)
  })
})

describe('holdStreamingTail', () => {
  it('holds back an unfinished table row until its line ends', () => {
    const head = '| a | b |\n| --- | --- |\n| 1 | 2 |\n'
    expect(holdStreamingTail(`${head}| 3 | 4`)).toBe(head)
    expect(holdStreamingTail(`${head}| 3 | 4 |\n`)).toBe(`${head}| 3 | 4 |\n`)
  })
  it('holds back a table header until its delimiter row is complete', () => {
    expect(holdStreamingTail('Intro\n\n| a | b |\n')).toBe('Intro\n\n')
    expect(holdStreamingTail('Intro\n\n| a | b |\n| --')).toBe('Intro\n\n')
    expect(holdStreamingTail('Intro\n\n| a | b |\n| --- | --- |\n')).toBe('Intro\n\n| a | b |\n| --- | --- |\n')
  })
  it('what is painted only ever grows (no text appears and then disappears)', () => {
    const samples = [ANSWER, 'a | b\n| x | y |\n| z | w |\nend', '| only | header |\nthen text\n\n| a |\n|---|\n| 1 |']
    for (const full of samples) {
      let prev = 0
      for (let i = 0; i <= full.length; i++) {
        const shown = holdStreamingTail(full.slice(0, i))
        expect(full.startsWith(shown)).toBe(true)
        expect(shown.length).toBeGreaterThanOrEqual(prev)
        prev = shown.length
      }
    }
  })
  it('leaves ordinary text, finished tables and fenced code alone', () => {
    expect(holdStreamingTail('Hello wor')).toBe('Hello wor')
    expect(holdStreamingTail('```\n| not a table')).toBe('```\n| not a table')
    expect(holdStreamingTail('a | b')).toBe('a | b')
  })
})
