// BL-270f: the desktop bell's 待处理 list shows why Auto-review still asks, in the same words
// as the phone's 待处理 card and the chat's approval card. A row without a review is unchanged.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Inbox } from '../src/renderer/src/ui/Inbox'
import { DEFAULT_NOTIFY } from '../src/renderer/src/lib/notify'
import { t as tr, setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))

const at = '2026-11-12T18:00:00.000Z'
const approval = (requestId: string, extra: Record<string, unknown> = {}) => ({
  kind: 'approval' as const,
  sessionId: 's1',
  requestId,
  title: '写周报',
  place: '周报',
  name: 'Bash',
  input: { command: 'python3 cleanup.py --all' },
  reason: '',
  askedAt: at,
  ...extra,
})
const question = (requestId: string) => ({
  kind: 'question' as const,
  sessionId: 's2',
  requestId,
  title: '发版准备',
  place: 'shop',
  questions: [{ question: '今晚几点发版？' }],
  askedAt: at,
})
const render = (now: { items: unknown[]; closed: unknown[]; now: string }) =>
  renderToStaticMarkup(
    createElement(Inbox, {
      tab: 'activity',
      onTab() {},
      waiting: [],
      items: [],
      settings: DEFAULT_NOTIFY,
      onSettings() {},
      onOpen() {},
      onReadAll() {},
      onClear() {},
      onTest() {},
      onClose() {},
      project: (c: string) => c.split('/').pop()!,
      now: now as any,
    }),
  )

describe('BL-270f Auto-review reason on the desktop 待处理 list', () => {
  it('a waiting approval with a review shows why, escaped; a row without one does not', () => {
    const html = render({
      items: [approval('r1', { review: '看不到 cleanup.py 会做什么，--all 可能删除文件' }), approval('r2'), question('q1')],
      closed: [],
      now: at,
    })
    expect(html).toContain('data-testid="bell-waiting"')
    expect(html.match(/data-testid="bell-waiting-row"/g)).toHaveLength(3)
    expect(html).toContain('data-testid="bell-waiting-review"')
    expect(html).toContain('Auto-review still asks you: 看不到 cleanup.py 会做什么，--all 可能删除文件')
    // only the reviewed approval, not the plain one or the question
    expect(html.match(/data-testid="bell-waiting-review"/g)).toHaveLength(1)
    expect(html).toContain('data-request="r2"')
    const r2 = html.split('data-request="r2"')[1]!.split('data-request="')[0]!
    expect(r2).not.toContain('bell-waiting-review')
    expect(r2).not.toContain('Auto-review still asks you')

    const escaped = render({
      items: [approval('rx', { review: '路径里有 <script>alert(1)</script> 和 & 符号' })],
      closed: [],
      now: at,
    })
    expect(escaped).toContain('Auto-review still asks you: 路径里有 &lt;script&gt;alert(1)&lt;/script&gt; 和 &amp; 符号')
    expect(escaped).not.toContain('<script>alert(1)</script>')

    setLangPref('zh-CN')
    const zh = render({
      items: [approval('r1', { review: '看不到 cleanup.py 会做什么' })],
      closed: [],
      now: at,
    })
    expect(zh).toContain('待处理')
    expect(zh).toContain('自动审查仍要你确认：看不到 cleanup.py 会做什么')
    expect(tr('Auto-review still asks you: {why}', { why: '看不到 cleanup.py 会做什么' })).toBe('自动审查仍要你确认：看不到 cleanup.py 会做什么')
  })
})
