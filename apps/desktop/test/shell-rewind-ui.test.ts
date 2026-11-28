import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

// INV-2d 「时光倒流」 slice 4: the rewind dialog and notice show what changes in the agent shell; App's rewind wiring moved out
const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src/renderer/src', p), 'utf8')

describe('INV-2d agent shell in the desktop', () => {
  it('the dialog lists the shell change when code is rewound; the notice has a one-line summary with the list on hover', () => {
    const d = src('ui/Rewind.tsx')
    expect(d).toContain('{o.code && plan.shell && (')
    expect(d).toContain('<ShellChangeList change={plan.shell} />')
    const n = src('ui/RewindNotice.tsx')
    expect(n).toContain('{info.shell && <ShellNote change={info.shell} />}')
    expect(n).toContain('{info.undone.shell && <ShellNote change={info.undone.shell} />}')
    const l = src('ui/ShellChange.tsx')
    // secret values are never drawn: only the name and a label
    expect(l).toContain("e.lost ? (")
    expect(l).toContain("t('secret (value hidden)')")
    expect(l).not.toMatch(/e\.secret[^?]*\?\s*<code>\{e\.(from|to)\}/)
  })
  it('App keeps only a call into ui/app-rewind.tsx (no behaviour change)', () => {
    const app = src('App.tsx')
    expect(app).toContain('= appRewind({')
    expect(app).not.toContain('function afterRewind')
    expect(app).not.toContain('async function forkAt')
    const r = src('ui/app-rewind.tsx')
    for (const s of ['function afterRewind(r: RewindResponse)', 'async function forkAt(index?: number)', 'if (r.chat) reloadChat()', "from './LazyPages'"]) expect(r).toContain(s)
    expect(app.split('\n').length).toBeLessThan(2830)
  })
  it('new strings are translated', () => {
    for (const k of ['Agent shell', 'Working directory', '(project folder)', 'secret value not kept, cannot be put back', 'secret (value hidden)', 'unset', 'back in {dir}', '{n} variable', '{n} variables', "The folder and variables of the agent's commands go back too. Secret values are never stored, so a secret can only come back while this app still remembers it."])
      expect(zhCN[k], k).toBeTruthy()
    expect(zhCN['Agent shell']).toBe('终端')
  })
})
