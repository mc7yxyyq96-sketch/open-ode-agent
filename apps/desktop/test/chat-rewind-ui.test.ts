import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState, withHistory } from '@ode/client'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'
import { STEP_MODES } from '../src/renderer/src/lib/rewind'

// INV-2c 「时光倒流」 slice 3: step rewinds can cut the chat too; the notice offers undo ⇄ redo and the chat reloads
const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')

describe('INV-2c chat rewinds in the desktop', () => {
  it('step mode offers code only / code + conversation', () => {
    expect(STEP_MODES.map((m) => m.id)).toEqual(['code', 'both'])
    const d = src('ui/Rewind.tsx')
    expect(d).toContain('const modes = step ? STEP_MODES : REWIND_MODES')
    expect(d).toContain('data-rw-widened')
  })
  it('the notice redoes an undone rewind, and a changed chat is read again', () => {
    const n = src('ui/RewindNotice.tsx')
    expect(n).toContain('data-redo-rewind onClick={() => void undo(info.redo)}')
    expect(n).toContain("info.undone.chat === 'restored'")
    expect(src('ui/app-chat-items.tsx')).toContain("r.chat === 'restored' || r.chat === 'cut' ? reloadChat?.() : undefined")
    const app = src('App.tsx')
    expect(app).toContain("a.t === 'history' ? withHistory(s, a.items)")
    expect(src('ui/app-rewind.tsx')).toContain('if (r.chat) reloadChat()')
  })
  it('the notice tracks undo → redo → undo; a reload keeps it', () => {
    let st = applyEvent(emptyState(), { type: 'session.rewound', index: 0, code: true, conversation: true, prompt: 'go', restored: ['/p/a'], restorePoint: -1 } as any)
    expect(st.items.at(-1)).toMatchObject({ rewind: { undo: -1, chat: true } })
    st = applyEvent(st, { type: 'session.rewind_undone', id: -1, restored: ['/p/a'], kept: [], conversation: true, kind: 'rewind', chat: 'restored', redo: -2 } as any)
    expect(st.items.at(-1)).toMatchObject({ rewind: { redo: -2, undone: { restored: 1, chat: 'restored' } } })
    expect((st.items.at(-1) as any).rewind.undo).toBeUndefined()
    st = withHistory(st, [{ kind: 'user', id: 'u', text: 'go', index: 0 } as any])
    expect(st.items.map((i) => i.kind)).toEqual(['user', 'notice'])
    st = applyEvent(st, { type: 'session.rewind_undone', id: -2, restored: ['/p/a'], kept: [], conversation: true, kind: 'undo', chat: 'cut', redo: -3 } as any)
    expect(st.items.at(-1)).toMatchObject({ rewind: { redone: true, undo: -3 } })
    expect((st.items.at(-1) as any).text).toMatch(/ · Rewind redone$/)
  })
  it('new strings are translated', () => {
    for (const k of [
      'Rewound to before step “{label}” ({n} of {total})',
      'conversation restored',
      'the conversation moved on since, so it was not restored',
      'Rewind redone',
      'Redo rewind',
      'Do the rewind again: files (and the conversation, if it was cut) go back to how the rewind left them.',
      'Rewind to before this step',
      ...STEP_MODES.map((m) => m.hint),
      'Calls the agent made in the same reply are undone too, so the code matches the conversation.',
    ])
      expect(zhCN[k], k).toBeTruthy()
    expect(zhCN['Redo rewind']).toBe('重做回退')
  })
})
