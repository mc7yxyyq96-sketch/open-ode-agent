// BL-355b: draft helpers + draft card in ApprovalBar / OpenBot
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { OutboundDraft } from '@ode/core'
import { draftEditPrompt, draftHasPreview, draftHeadline, DRAFT_EDIT_DENY } from '../src/renderer/src/lib/outbound-draft'
import { setLangPref } from '../src/renderer/src/i18n'

const push: OutboundDraft = {
  kind: 'push',
  target: 'origin main',
  body: 'git push origin main',
  tool: 'Bash',
  why: 'pushes code to a remote',
}
const mail: OutboundDraft = {
  kind: 'mail',
  target: 'alice@example.com',
  subject: 'Hello',
  body: 'mail -s Hello alice@example.com',
  tool: 'Bash',
  why: 'sends an e-mail',
}

describe('BL-355b outbound draft helpers', () => {
  it('detects a draft payload and builds edit prompt / headline', () => {
    expect(draftHasPreview(push)).toBe(true)
    expect(draftHasPreview(undefined)).toBe(false)
    expect(draftHeadline(push)).toBe('This will push code to origin main')
    expect(draftEditPrompt(mail)).toMatch(/alice@example.com/)
    expect(draftEditPrompt(mail)).toMatch(/Please revise this draft before sending/)
    expect(DRAFT_EDIT_DENY).toMatch(/edit this draft/)
  })
  it('reads the headline in Chinese', () => {
    setLangPref('zh-CN')
    expect(draftHeadline(mail)).toBe('将发送给 alice@example.com')
    setLangPref('en')
  })
})
