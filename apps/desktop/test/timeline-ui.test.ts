import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

// INV-2f 「时光倒流」 slice 6: timeline panel (palette + header button), diff previews in the dialogs, step button on tool rows
const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')

describe('INV-2f timeline and diff preview in the desktop', () => {
  it('the timeline opens from the palette and the chat header, and drives the usual dialogs / undo', () => {
    const cmds = src('ui/app-commands.tsx')
    expect(cmds).toContain("id: 'rewind.timeline'")
    expect(cmds).toContain("setOverlay({ kind: 'timeline' })")
    const app = src('App.tsx')
    expect(app).toContain("{detail && <TimelineButton onClick={() => setOverlay({ kind: 'timeline' })} />}")
    expect(app).toContain("(overlay?.kind === 'rewind' || overlay?.kind === 'timeline') && rewindOverlay(overlay)")
    expect(app.split('\n').length).toBeLessThanOrEqual(2805)
    const r = src('ui/app-rewind.tsx')
    expect(r).toContain("onRewind={(index, step) => d.setOverlay({ kind: 'rewind', index, ...(step ? { step } : {}) })}")
    const tl = src('ui/Timeline.tsx')
    for (const s of ['client.timeline(sessionId)', 'client.undoRewind(sessionId, id)', "p.kind === 'undo' ? t('Redo rewind') : t('Undo rewind')", 'shellText(m.shell)', 'at={{ point: p.id }}']) expect(tl).toContain(s)
    // secret values never drawn in the timeline's terminal line
    expect(tl).toContain("e.secret ? `${e.name} ${t('secret (value hidden)')}`")
  })
  it('rewind and attempt dialogs have a collapsed, lazily loaded diff per file', () => {
    const d = src('ui/RewindDiff.tsx')
    expect(d).toContain('const [open, setOpen] = useState(false)')
    expect(d).toContain('client.rewindDiff(sessionId, path, at)')
    for (const k of ["d?.kind === 'binary'", "d?.kind === 'too-large'", 'd.truncated', 'd.redacted']) expect(d).toContain(k)
    expect(src('ui/Rewind.tsx')).toContain('<RewindDiff client={client} sessionId={sessionId} at={step ? { step: plan.step?.toolCallId ?? step } : { index }} path={f.path} />')
    expect(src('ui/AttemptFork.tsx')).toContain('path={`${plan.root}/${f.path}`}')
  })
  it('tool rows (MoveFile / RenameSymbol) get the step rewind button outside the row button', () => {
    const t = src('ui/Tool.tsx')
    expect(t).toMatch(/<\/button>\n\s+\{\/\* INV-2f[^\n]*\*\/\}\n\s+\{t\.status === 'done' && \(\n\s+<span className="trow-step">\n\s+<StepRewindButton id=\{t\.id\} \/>/)
  })
  it('every string of the new parts is translated', () => {
    const keys = ['ui/Timeline.tsx', 'ui/RewindDiff.tsx'].flatMap((f) => [...src(f).matchAll(/\bt\('((?:[^'\\]|\\.)+)'/g), ...src(f).matchAll(/\btn\([^,]+, '([^']+)', '([^']+)'/g)].flatMap((m) => m.slice(1)))
    expect(keys.length).toBeGreaterThan(20)
    for (const k of keys) expect(zhCN[k.replace(/\\'/g, "'")], k).toBeTruthy()
    expect(zhCN['Timeline']).toBe('时间线')
    expect(zhCN['Rewind timeline']).toBeTruthy()
  })
})
