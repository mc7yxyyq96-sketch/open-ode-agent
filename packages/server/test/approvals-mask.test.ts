import { describe, expect, it } from 'vitest'
import { hideSecrets, inboxInput, previewKind } from '../src/approvals-routes'

// INV-7b follow-up: the 待批准 page / /api/approvals / reminders mask through core's redactDisplay
describe('approvals masking via redactDisplay', () => {
  it('masks a command as a command: secret flags and inline assignments', () => {
    const input = inboxInput('Bash', { command: 'deploy --password hunter2secret && DEPLOY_TOKEN=s3cr3tvalue99 ./run', description: 'deploy' }) as Record<string, string>
    expect(input.command).not.toContain('hunter2secret')
    expect(input.command).not.toContain('s3cr3tvalue99')
    expect(input.command).toContain('./run')
    expect(input.description).toBe('deploy')
  })
  it('a diff keeps its prefixes, the key line is hidden', () => {
    const out = hideSecrets('--- a/.env\n+++ b/.env\n-API_KEY=old\n+API_KEY=sk-livevalue1234567890abcd\n context', previewKind('Edit'))
    expect(out).not.toContain('sk-livevalue1234567890abcd')
    expect(out.split('\n')).toHaveLength(5)
    expect(out.split('\n')[3]!.startsWith('+API_KEY=')).toBe(true)
  })
  it('picks the kind from the tool', () => {
    expect([previewKind('Bash'), previewKind('PowerShell'), previewKind('Write'), previewKind('WebFetch')]).toEqual(['command', 'command', 'diff', 'text'])
  })
})
