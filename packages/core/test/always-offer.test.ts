// INV-7c: one rule for when "Always allow" is offered (desktop card, phone 待批准, the server's phone check)
import { describe, expect, it } from 'vitest'
import { alwaysOffer, alwaysRuleParts, draftShown, isSafetyReason } from '../src/permission/always-offer'

const draft = { kind: 'push', tool: 'Bash', why: 'git push', body: 'git push origin main' }

describe('alwaysOffer', () => {
  it('a plain card with a rule core suggested: always, kept for the chat', () => {
    expect(alwaysOffer({ suggestedRule: 'Bash(make check*)', reason: 'commands require approval' })).toEqual({ kind: 'rule', rule: 'Bash(make check*)' })
    expect(alwaysOffer({ reason: 'commands require approval' })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: '' })).toBeUndefined()
    expect(alwaysOffer(undefined)).toBeUndefined()
  })
  it('never for safety checks, sensitive website actions or outbound drafts; outside the sandbox only with a rule', () => {
    expect(alwaysOffer({ suggestedRule: 'Bash(sudo make*)', safety: true })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: 'Bash(x*)', reason: 'dangerous command: sudo' })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: 'Bash(x*)', reason: 'command could not be parsed safely' })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: 'Browser', sensitive: { category: 'payment' } })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: 'Bash(git push*)', draft })).toBeUndefined()
    expect(alwaysOffer({ suggestedRule: 'Bash(git push*)', draft: { kind: 'push' } })).toEqual({ kind: 'rule', rule: 'Bash(git push*)' })
    expect(alwaysOffer({ outsideSandbox: 'needs network' })).toBeUndefined()
    expect(alwaysOffer({ outsideSandbox: '', suggestedRule: 'BashOutsideSandbox(npm install*)' })).toEqual({ kind: 'outside', rule: 'BashOutsideSandbox(npm install*)' })
    expect(alwaysOffer({ outsideSandbox: 'x', sensitive: { category: 'send' }, suggestedRule: 'R' })).toBeUndefined()
  })
  it('helpers: safety reasons, drafts, rule parts', () => {
    expect(isSafetyReason('writes outside the workspace (/etc/x)')).toBe(true)
    expect(isSafetyReason('commands require approval')).toBe(false)
    expect(isSafetyReason(undefined)).toBe(false)
    expect(draftShown(draft)).toBe(true)
    expect(draftShown({ body: 'x' })).toBe(false)
    expect(alwaysRuleParts('Bash(npm test:*)')).toEqual({ tool: 'Bash', spec: 'npm test' })
    expect(alwaysRuleParts('Bash(make check*)')).toEqual({ tool: 'Bash', spec: 'make check' })
    expect(alwaysRuleParts('Edit(src/**)')).toEqual({ tool: 'Edit', spec: 'src/**' })
    expect(alwaysRuleParts('WebFetch')).toEqual({ tool: 'WebFetch' })
    expect(alwaysRuleParts('mcp__github__merge()')).toEqual({ tool: 'mcp__github__merge' })
  })
})
