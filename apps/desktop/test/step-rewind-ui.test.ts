import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

// INV-2b 「时光倒流」 slice 2: edit cards can rewind the code to just before their tool call
const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')

describe('INV-2b step rewind in the desktop', () => {
  it('a finished edit card shows the button only for steps the server still has', () => {
    const tool = src('ui/Tool.tsx')
    expect(tool).toContain("{!awaiting && t.status === 'done' && <StepRewindButton id={t.id} />}")
    const s = src('ui/StepRewind.tsx')
    expect(s).toContain('if (!ctx?.has(id)) return null')
    expect(s).toContain('client.rewindSteps(sessionId)')
    expect(s).toContain('if (!client || !sessionId || busy) return')
    expect(src('ui/app-chat-items.tsx')).toContain("onOpen={(index, step) => setOverlay({ kind: 'rewind', index, step })}")
    expect(src('ui/app-rewind.tsx')).toContain('step={o.step}')
    expect(src('App.tsx')).toContain("overlay?.kind === 'rewind' || overlay?.kind === 'timeline') && rewindOverlay(overlay)}")
  })
  it('the dialog in step mode starts as code only and sends the step (INV-2c: code + conversation on request)', () => {
    const d = src('ui/Rewind.tsx')
    expect(d).toContain("client.stepRewindPreview(sessionId, step, mode === 'both')")
    expect(d).toContain("...(step ? { step, conversation: mode === 'both' } : {})")
    expect(d).toContain("useState<RewindMode>(step ? 'code' : 'both')")
  })
  it('new strings are translated', () => {
    for (const k of [
      'Rewind code to before this step',
      'step {n} of {total} for this message',
      'Code rewound to before step “{label}” ({n} of {total})',
      'Files go back to how they were just before this edit; the edits after it (also in later messages) are undone. The conversation stays and the agent is told.',
      'Put the files back the way they were just before this edit (and undo the edits after it). The conversation stays.',
    ])
      expect(zhCN[k], k).toBeTruthy()
    expect(zhCN['Rewind code to before this step']).toBe('代码回到这一步之前')
  })
})
