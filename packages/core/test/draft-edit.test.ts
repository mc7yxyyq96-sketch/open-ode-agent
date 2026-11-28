// INV-7d: one rule for what an answer may add or change — a deny reason (length cap) and an MCP draft's text
import { describe, expect, it } from 'vitest'
import { answerProblem, applyDraftEdit, DENY_REASON_MAX, DRAFT_EDIT_MAX, draftEditField, draftEditText, shapeOutboundDraft } from '../src'

const mcp = (input: Record<string, unknown>, name = 'mcp__wecom__send_message') => ({ name, input, draft: shapeOutboundDraft({ tool: name, input }, 'dangerous command: sends, posts, pays or deletes through an MCP tool') })

describe('draft-edit', () => {
  it('only an MCP draft’s text field is editable; never a shell command’s draft or a non-draft', () => {
    expect(draftEditField(mcp({ to: '产品群', text: '今晚 8 点发版' }))).toBe('text')
    expect(draftEditText(mcp({ chat_id: 'c1', message: 'hi' }))).toBe('hi')
    expect(draftEditField(mcp({ to: 'x', count: 3 }))).toBeUndefined()
    const push = { name: 'Bash', input: { command: 'git push origin main' }, draft: shapeOutboundDraft({ tool: 'Bash', command: 'git push origin main' }, 'dangerous command: pushes code to a remote') }
    expect(push.draft).toBeTruthy()
    expect(draftEditField(push)).toBeUndefined()
    expect(draftEditField({ name: 'mcp__wecom__send_message', input: { text: 'x' } })).toBeUndefined()
  })
  it('checks reasons and edits, and applies an edit to the text only', () => {
    const p = mcp({ to: '产品群', text: '今晚 8 点发版' })
    expect(answerProblem(p, { decision: 'deny', message: '等一下' })).toBeUndefined()
    expect(answerProblem(p, { decision: 'deny', message: 'x'.repeat(DENY_REASON_MAX + 1) })?.code).toBe('reason_too_long')
    expect(answerProblem(p, { decision: 'deny', edit: { body: 'y' } })?.code).toBe('edit_not_allowed')
    expect(answerProblem({ name: 'Bash', input: { command: 'echo hi' } }, { decision: 'approve', edit: { body: 'y' } })?.code).toBe('edit_not_allowed')
    expect(answerProblem(p, { decision: 'approve', edit: { body: '  ' } })?.code).toBe('edit_empty')
    expect(answerProblem(p, { decision: 'approve', edit: { body: 'z'.repeat(DRAFT_EDIT_MAX + 1) } })?.code).toBe('edit_too_long')
    expect(applyDraftEdit(p, '今晚 9 点发版')).toEqual({ to: '产品群', text: '今晚 9 点发版' })
    expect(applyDraftEdit(p, 42)).toBeUndefined()
  })
})
