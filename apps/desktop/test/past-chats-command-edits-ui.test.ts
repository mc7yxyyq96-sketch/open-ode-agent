// BL-188: files changed by shell commands in past-chat file look-backs — "2 edits of the file (1 by a command)" in the
// chat rows (read back from the tool text) and on the Memory preview cards
// @vitest-environment jsdom
import { pastChatTouchingText } from '@ode/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { _resetLocale } from '../src/renderer/src/i18n'
import { parsePastChatList } from '../src/renderer/src/lib/past-chats'
import { pastChatEditsLabel, ToolRow } from '../src/renderer/src/ui/Tool'
import { PastChatRecapCard } from '../src/renderer/src/ui/PastChatsPreview'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = '')))

const CWD = '/w/shop'
const recap = { asked: 'Rename the flag', outcome: 'Renamed.', changed: ['src/flags.ts', 'README.md'], changedCount: 2, byCommand: 1, commands: 2, toolCalls: 3, messages: 4 }
const chat = (id: string, edits: number, commandEdits?: number) => ({ id, title: 'Rename the flag', cwd: CWD, when: '2026-10-27T17:40:00.000Z', here: true, recap, edits, ...(commandEdits ? { commandEdits } : {}) })
const text = (chats: any[]) => pastChatTouchingText({ chats, scope: 'here', widened: false, scanned: 4, file: 'src/flags.ts' } as any)

async function mount(el: any) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(el))
  return box
}

describe('PastChats file look-back counts shell commands (BL-188)', () => {
  it('reads "(N by a command)" back from the tool text', () => {
    const r = parsePastChatList(text([chat('aaaa1111-x', 3, 1), chat('bbbb2222-x', 1, 1), chat('cccc3333-x', 2, 2), chat('dddd4444-x', 2)]))!
    expect(r.chats.map((c) => [c.id, c.edits, c.commandEdits])).toEqual([
      ['aaaa1111', 3, 1],
      ['bbbb2222', 1, 1],
      ['cccc3333', 2, 2],
      ['dddd4444', 2, undefined],
    ])
    expect(r.chats.every((c) => c.place === undefined && c.messages === 4)).toBe(true)
  })
  it('labels, en and zh', () => {
    expect(pastChatEditsLabel(2)).toBe('2 edits of the file')
    expect(pastChatEditsLabel(3, 1)).toBe('3 edits of the file (1 by a command)')
    expect(pastChatEditsLabel(3, 2)).toBe('3 edits of the file (2 by commands)')
    expect(pastChatEditsLabel(1, 1)).toBe('1 edit of the file (by a command)')
    expect(pastChatEditsLabel(2, 2)).toBe('2 edits of the file (all by commands)')
    _resetLocale({ pref: 'zh-CN' })
    expect(pastChatEditsLabel(3, 1)).not.toMatch(/by a command|edits of/)
    expect(pastChatEditsLabel(1, 1)).toContain('由命令改')
  })
  it('chat row and Memory preview card show it; the footnote says which commands count', async () => {
    const box = await mount(
      createElement('div', null, [
        createElement(ToolRow, { key: 1, t: { id: 'a', name: 'PastChats', status: 'done', input: { file: 'src/flags.ts' }, output: text([chat('aaaa1111-x', 3, 1)]) } as any, cwd: CWD }),
        createElement(PastChatRecapCard, { key: 2, c: chat('bbbb2222-x', 1, 1) as any, today: '2026-10-31' }),
      ]),
    )
    await act(async () => (box.querySelector('.trow.pastchats .trow-head') as HTMLElement).click())
    // BL-189: the command share is a chip; its tooltip keeps the whole sentence
    expect(box.querySelector('[data-testid="pc-recaps"] .pc-hit-meta')!.textContent).toContain('3 edits of the file')
    expect(box.querySelector('[data-testid="pc-recaps"] .pc-cmd-edit')!.textContent!.trim()).toBe('1 by a command')
    expect(box.querySelector('[data-testid="pc-recaps"] .pc-cmd-edit')!.getAttribute('title')).toBe('3 edits of the file (1 by a command)')
    expect(box.querySelector('[data-testid="pc-recaps"] .pc-foot')!.textContent).toContain('sed -i, mv, rm, > file, git checkout --')
    expect(box.querySelector('.mem-recap .mem-past-hit-meta .pc-cmd-edit')!.getAttribute('title')).toBe('1 edit of the file (by a command)')
    expect(box.querySelector('.mem-recap .mem-past-hit-meta .pc-cmd-edit')!.textContent!.trim()).toBe('by a command')
  })
})
