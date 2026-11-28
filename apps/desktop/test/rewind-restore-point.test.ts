import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isNoop, rewindSummary, willKeep } from '../src/renderer/src/lib/rewind'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

// INV-2a 「时光倒流」 slice 1: the dialog keeps files you changed unless you tick overwrite; the chat notice can undo
const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')
const plan = {
  files: [
    { path: '/p/a.ts', action: 'restore' as const, changedOutside: true },
    { path: '/p/b.ts', action: 'recreate' as const, changedOutside: true },
    { path: '/p/c.ts', action: 'delete' as const },
  ],
  messagesRemoved: 3,
  irreversible: [],
}

describe('INV-2a rewind dialog + notice', () => {
  it('keeps a file changed outside the agent unless overwriting (a deleted one is recreated)', () => {
    expect(willKeep(plan.files[0]!)).toBe(true)
    expect(willKeep(plan.files[0]!, true)).toBe(false)
    expect(willKeep(plan.files[1]!)).toBe(false)
    expect(willKeep(plan.files[2]!)).toBe(false)
    expect(rewindSummary(plan, 'code')).toBe('Restore 2 files, keep 1 file you changed, keep the conversation.')
    expect(rewindSummary(plan, 'code', true)).toBe('Restore 3 files, keep the conversation.')
    const only = { files: [plan.files[0]!], messagesRemoved: 0 }
    expect(isNoop(only, 'code')).toBe(true)
    expect(isNoop(only, 'code', true)).toBe(false)
  })
  it('the dialog sends overwriteChanged only when ticked and says every rewind can be undone', () => {
    const s = src('ui/Rewind.tsx')
    expect(s).toContain("...(overwrite ? { overwriteChanged: true } : {})")
    expect(s).toContain('data-rw-overwrite')
    expect(s).toContain('Every rewind leaves a restore point: you can undo it from the chat.')
    expect(s).not.toContain('restoring overwrites that')
  })
  it('the chat notice has an Undo rewind button wired to the client', () => {
    const n = src('ui/RewindNotice.tsx')
    expect(n).toContain('client.undoRewind(sessionId, id)')
    expect(n).toContain('async function undo(id = info.undo)')
    expect(n).toContain('disabled={busy || working}')
    expect(src('ui/app-chat-items.tsx')).toContain('if (it.rewind) return <RewindNotice')
  })
  it('every new string has a Chinese translation', () => {
    const keys = [
      'Undo rewind',
      'Rewind undone',
      'Rewound to before “{prompt}”',
      'Code rewound to before “{prompt}”',
      '{n} files restored',
      '{n} files you changed were kept',
      '{n} files put back',
      '{n} files changed since were left as they are',
      'keep {n} files you changed',
      "Also overwrite the {n} files changed outside the agent's edits",
      'Off: they stay exactly as they are now.',
      'Their current content is saved first, so you can still undo this.',
      'Every rewind leaves a restore point: you can undo it from the chat.',
      "Changed after the agent's last edit (by you or a command). Kept as it is unless you choose to overwrite it.",
      'Put the files back the way they were just before this rewind. Files changed since are left as they are.',
    ]
    for (const k of keys) expect(zhCN[k], k).toBeTruthy()
    expect(zhCN['Undo rewind']).toBe('撤销回退')
  })
})
