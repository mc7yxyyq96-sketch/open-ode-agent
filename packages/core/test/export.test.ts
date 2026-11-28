import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModelMessage } from 'ai'
import { exportFilename, exportSession, exportSlug, EXPORT_RESULT_LIMIT, sessionToMarkdown, SqliteSessionStore, type SessionMeta } from '../src'

const meta: SessionMeta = {
  id: '1a2b3c4d-0000-4000-8000-000000000000',
  cwd: '/tmp/proj',
  model: 'mock|mock-1',
  title: 'Fix flaky retry test',
  createdAt: '2026-10-29T10:00:00.000Z',
}
const now = new Date('2026-10-29T12:30:00.000Z')

const messages: ModelMessage[] = [
  { role: 'user', content: '<system-reminder>secret context</system-reminder>\nWhy does retry fail?' },
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: 'Look at the test first.' },
      { type: 'text', text: 'Let me read it.' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'Read', input: { file_path: 'src/retry.ts' } },
    ],
  } as any,
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'Read', output: { type: 'text', value: 'const x = ```fenced```' } }] } as any,
  { role: 'assistant', content: [{ type: 'text', text: 'The timer is not faked.' }] },
]

describe('session export', () => {
  it('slugs titles safely, keeping CJK and falling back to "session"', () => {
    expect(exportSlug('Fix: flaky retry test!')).toBe('fix-flaky-retry-test')
    expect(exportSlug('修复 重试 测试')).toBe('修复-重试-测试')
    expect(exportSlug('Café déjà vu')).toBe('cafe-deja-vu')
    expect(exportSlug('../../etc/passwd')).toBe('etc-passwd')
    expect(exportSlug('')).toBe('session')
    expect(exportSlug(undefined)).toBe('session')
    expect(exportSlug('a'.repeat(100))).toHaveLength(60)
    expect(exportFilename(meta, 'markdown')).toBe('fix-flaky-retry-test-1a2b3c4d.md')
    expect(exportFilename({ id: meta.id }, 'json')).toBe('session-1a2b3c4d.json')
  })

  it('renders a readable Markdown transcript', () => {
    const md = sessionToMarkdown(meta, messages, now)
    expect(md.startsWith('# Fix flaky retry test\n')).toBe(true)
    expect(md).toContain('> Folder `/tmp/proj` · Model `mock|mock-1` · Started 2026-10-29 10:00 UTC · Exported 2026-10-29 12:30 UTC')
    expect(md).toContain('## You\n\nWhy does retry fail?')
    expect(md).not.toContain('secret context')
    expect(md).toContain('<details><summary>Thinking</summary>')
    expect(md).toContain('- **Read** `src/retry.ts`')
    expect(md).toContain('<details><summary>Read result</summary>')
    // fence longer than the backticks inside the result
    expect(md).toContain('````\nconst x = ```fenced```\n````')
    // consecutive assistant messages share one heading
    expect(md.match(/## Agent/g)).toHaveLength(1)
    expect(md).toContain('The timer is not faked.')
    expect(md.endsWith('\n')).toBe(true)
    expect(md).not.toMatch(/\n{3,}/)
  })

  it('clips long tool output in Markdown, notes forks, and keeps everything in JSON', () => {
    const big = 'x'.repeat(EXPORT_RESULT_LIMIT + 500)
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'run it' },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't', toolName: 'Bash', output: { type: 'text', value: big } }] } as any,
    ]
    const forked = { ...meta, forkedFrom: { id: 'abcdef12-0000', title: 'Original' } } as SessionMeta
    const md = exportSession(forked, msgs, 'markdown', now)
    expect(md.mimeType).toBe('text/markdown')
    expect(md.content).toContain('(500 more characters)')
    expect(md.content).toContain('Forked from “Original” (`abcdef12`)')
    const js = exportSession(forked, msgs, 'json', now)
    expect(js.filename.endsWith('.json')).toBe(true)
    const parsed = JSON.parse(js.content)
    expect(parsed).toMatchObject({ format: 'agent-session', version: 1, exportedAt: now.toISOString(), meta: { id: meta.id } })
    expect(parsed.messages[1].content[0].output.value).toHaveLength(big.length)
  })

  it('untitled sessions get a placeholder heading', () => {
    expect(sessionToMarkdown({ ...meta, title: undefined }, [], now).startsWith('# Untitled session')).toBe(true)
  })

  it('pin / archive timestamps persist in SQLite and can be cleared', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pin-'))
    const file = path.join(dir, 'sessions.db')
    let st = new SqliteSessionStore(file)
    st.create(meta)
    st.updateMeta(meta.id, { pinnedAt: '2026-10-29T11:00:00.000Z', title: 'Renamed' })
    st.close()
    st = new SqliteSessionStore(file)
    expect(st.get(meta.id)!.meta).toMatchObject({ pinnedAt: '2026-10-29T11:00:00.000Z', title: 'Renamed' })
    st.updateMeta(meta.id, { pinnedAt: undefined, archivedAt: '2026-10-29T11:05:00.000Z' })
    const m = st.list().find((x) => x.id === meta.id)!
    expect(m.pinnedAt).toBeUndefined()
    expect(m.archivedAt).toBe('2026-10-29T11:05:00.000Z')
    st.close()
  })
})
