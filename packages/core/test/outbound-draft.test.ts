import { describe, expect, it } from 'vitest'
import { shapeOutboundDraft, outboundDraftHeadlineKey } from '../src/permission/outbound-draft'

describe('BL-355b shapeOutboundDraft', () => {
  it('shapes a mail command with subject and recipient', () => {
    const d = shapeOutboundDraft(
      { tool: 'Bash', command: 'mail -s "Hello there" alice@example.com' },
      'dangerous command: sends an e-mail',
    )
    expect(d).toMatchObject({
      kind: 'mail',
      target: 'alice@example.com',
      subject: 'Hello there',
      tool: 'Bash',
      why: 'sends an e-mail',
    })
    expect(d!.body).toContain('mail')
    expect(outboundDraftHeadlineKey(d!)).toBe('This will be sent to {target}')
  })

  it('shapes curl POST with URL and body', () => {
    const d = shapeOutboundDraft(
      { tool: 'Bash', command: "curl -X POST https://api.example.com/hook -d '{\"ok\":true}'" },
      'dangerous command: sends data to a web service',
    )
    expect(d).toMatchObject({ kind: 'web', target: 'https://api.example.com/hook', body: '{"ok":true}' })
  })

  it('shapes git push with remote/branch', () => {
    const d = shapeOutboundDraft(
      { tool: 'Bash', command: 'git push origin main' },
      'dangerous command: pushes code to a remote',
    )
    expect(d).toMatchObject({ kind: 'push', target: 'origin main', why: 'pushes code to a remote' })
  })

  it('shapes an MCP send tool from input fields', () => {
    const d = shapeOutboundDraft(
      {
        tool: 'mcp__slack__send_message',
        input: { channel: '#general', text: 'Ship it tonight' },
      },
      'dangerous command: sends, posts, pays or deletes through an MCP tool',
    )
    expect(d).toMatchObject({
      kind: 'mcp',
      target: '#general',
      body: 'Ship it tonight',
      tool: 'mcp__slack__send_message',
    })
    expect(outboundDraftHeadlineKey(d!)).toBe('This will send through {target}')
  })

  it('returns undefined for non-outbound safety reasons (sudo / rm -rf)', () => {
    expect(shapeOutboundDraft({ tool: 'Bash', command: 'sudo apt update' }, 'dangerous command: uses sudo')).toBeUndefined()
    expect(
      shapeOutboundDraft({ tool: 'Bash', command: 'rm -rf /tmp/x' }, 'dangerous command: recursive force delete (rm -rf)'),
    ).toBeUndefined()
  })
})
