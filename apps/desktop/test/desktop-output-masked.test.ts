// INV-7i: on the computer, a tool's output (a Read of .env), an agent's reply and a command carrying a key only the
// vault knows are masked on screen — with the server's salted hashes, never the value; the reply is masked by key
// format only, so ordinary code is left as written; a notification of a request answered elsewhere is withdrawn.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Md } from '../src/renderer/src/ui/Code'
import { LinkedOutput } from '../src/renderer/src/ui/FilePeek'
import { hideHinted, maskCommand, maskOutput, maskReply, setSecretHints } from '../src/renderer/src/lib/mask'
import { sha256Hex } from '../src/renderer/src/lib/sha256'
import { activityNotice, closeSystemNotice, DEFAULT_NOTIFY, rememberNotice, systemNotice } from '../src/renderer/src/lib/notify'
import { parseNotifyRequest } from '../src/shared/notify'

const VAULT = ['q9Zt4Lm2', 'Vx8Rw1Np7Kd3'].join('')
const FAKE = ['tk', 'live', 'Q7w9E2r4T6y8U0i1O3p5'].join('_')
const GH = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
const pieces = (t: string) => Array.from({ length: t.length - 9 }, (_, i) => t.slice(i, i + 10))
const leaks = (s: string) => [...pieces(FAKE), ...pieces(GH), ...pieces(VAULT)].filter((p) => s.includes(p))
const hint = (salt: string, v: string) => ({ salt, lengths: [v.length], hashes: [createHash('sha256').update(salt + v).digest('hex')] })
afterEach(() => setSecretHints(undefined))

describe('INV-7i: output, replies, vault-only keys', () => {
  it('sha256 matches node:crypto (ASCII, CJK, long input)', () => {
    for (const s of ['', 'abc', '税率检查 DEPLOY', 'x'.repeat(200)]) expect(sha256Hex(s)).toBe(createHash('sha256').update(s).digest('hex'))
  })

  it('a Read of .env and other tool output: masked on screen', () => {
    const out = `     1\tDEPLOY_TOKEN=${FAKE}\n     2\tGITHUB=${GH}\n     3\tPORT=3000`
    const html = renderToStaticMarkup(createElement(LinkedOutput, { text: out, tool: 'Read' }))
    expect(leaks(html)).toEqual([])
    expect(html).toContain('PORT=3000')
    expect(maskOutput(out)).toContain('     1\tDEPLOY_TOKEN=[REDACTED]')
  })

  it('a reply: key formats go, ordinary code stays as written', () => {
    const md = `部署好了，令牌是 ${GH}。\n\n\`\`\`ts\nconst token = getToken()\nconst cfg = { password: req.body.password }\n\`\`\``
    const html = renderToStaticMarkup(createElement(Md, { text: md }))
    expect(leaks(html)).toEqual([])
    expect(html).toContain('getToken()')
    expect(html).toContain('req.body.password')
    expect(maskReply('const token = getToken()')).toBe('const token = getToken()')
  })

  it('a key only the vault knows: masked through the hints (command card, output, reply), not without them', () => {
    const cmd = `curl -H "X-Key: ${VAULT}" https://example.invalid && echo ${VAULT}`
    expect(maskCommand(cmd)).toContain(VAULT) // the rules alone can't know it
    setSecretHints(hint('s1', VAULT))
    expect(leaks(maskCommand(cmd))).toEqual([])
    expect(leaks(maskOutput(`key=${VAULT}\nok`))).toEqual([])
    expect(leaks(maskReply(`用 ${VAULT} 登录`))).toEqual([])
    expect(hideHinted('echo hello world')).toBe('echo hello world')
    setSecretHints(hint('s2', VAULT)) // a new salt: the old hashes are useless
    expect(leaks(maskCommand(cmd))).toEqual([])
    setSecretHints({ ...hint('s3', 'something-else-1'), salt: 's3' })
    expect(maskCommand(cmd)).toContain(VAULT)
  })

  it('a waiting notice carries its request id; an answer withdraws it; the IPC tag is checked', () => {
    const n = systemNotice({ kind: 'waiting', attention: 'approval', requestId: 'r-1', text: 'Run: echo hi', sessionId: 's1', title: '调整税率', cwd: '/w/shop', at: '' } as any, { ...DEFAULT_NOTIFY, enabled: true }, { focused: false, viewing: 'x' }, () => 'shop')
    expect(n?.tag).toBe('r-1')
    const close = vi.fn(async () => true)
    ;(window as any).agent = { notify: { close } }
    const web = { close: vi.fn() }
    rememberNotice('r-1', web)
    closeSystemNotice('r-1')
    expect(close).toHaveBeenCalledWith('r-1')
    expect(web.close).toHaveBeenCalled()
    // the activity line of an answer (here or on the phone) withdraws it
    expect(activityNotice({ kind: 'resumed', requestId: 'r-2', how: 'allow', via: 'phone', sessionId: 's1', title: '调整税率', cwd: '/w/shop', at: '' } as any, { ...DEFAULT_NOTIFY, enabled: true }, { focused: false, viewing: 'x' }, () => 'shop')).toBeNull()
    expect(close).toHaveBeenCalledWith('r-2')
    delete (window as any).agent
    expect(parseNotifyRequest({ title: 't', tag: 'r-1' })?.tag).toBe('r-1')
    expect(parseNotifyRequest({ title: 't', tag: '../x y' })?.tag).toBeUndefined()
  })
})
