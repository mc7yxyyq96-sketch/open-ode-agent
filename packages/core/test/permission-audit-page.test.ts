// BL-234: readPermissionAuditPage — the newest `limit` decisions before `until`, and how many older ones match,
// across the live log and its rotated generation (so the desktop panel's "Load earlier" reaches everything kept).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readPermissionAuditPage, rotatedAuditPath, type PermissionAuditEntry } from '../src'

const T0 = Date.parse('2026-10-01T00:00:00.000Z')
const entry = (i: number, sessionId = 's1'): PermissionAuditEntry =>
  ({ at: new Date(T0 + i * 60_000).toISOString(), sessionId, toolCallId: `c${i}`, tool: 'Bash', kind: 'exec', subject: `cmd ${i}`, outcome: 'allowed', by: 'user', answer: 'once', asked: true, reason: 'commands require approval', mode: 'default' }) as PermissionAuditEntry
const write = (file: string, rows: PermissionAuditEntry[]) => fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-page-'))
  const file = path.join(dir, 'permissions.jsonl')
  // 0..9 rotated away, 10..19 live; odd ones belong to another chat
  write(rotatedAuditPath(file), Array.from({ length: 10 }, (_, i) => entry(i, i % 2 ? 's2' : 's1')))
  write(file, Array.from({ length: 10 }, (_, i) => entry(i + 10, (i + 10) % 2 ? 's2' : 's1')))
  fs.appendFileSync(file, '{"torn": \n')
  return file
}
const subjects = (r: { entries: PermissionAuditEntry[] }) => r.entries.map((e) => e.subject)

describe('readPermissionAuditPage (BL-234)', () => {
  it('returns the newest page, oldest first, and counts the older ones in both generations', () => {
    const file = setup()
    const p = readPermissionAuditPage(file, { limit: 4 })
    expect(subjects(p)).toEqual(['cmd 16', 'cmd 17', 'cmd 18', 'cmd 19'])
    expect(p.earlier).toBe(16)
    expect(readPermissionAuditPage(file, { limit: 50 })).toMatchObject({ earlier: 0 })
    expect(readPermissionAuditPage(file, { limit: 50 }).entries).toHaveLength(20)
  })

  it('pages back with an exclusive until until nothing is left, every decision exactly once', () => {
    const file = setup()
    const seen: string[] = []
    let until: number | undefined
    for (let guard = 0; guard < 10; guard++) {
      const p = readPermissionAuditPage(file, { limit: 6, until })
      seen.unshift(...subjects(p))
      if (!p.earlier) break
      until = Date.parse(p.entries[0]!.at)
    }
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => `cmd ${i}`))
  })

  it('filters by session before paging', () => {
    const file = setup()
    const p = readPermissionAuditPage(file, { sessionId: 's2', limit: 3, until: T0 + 15 * 60_000 })
    expect(subjects(p)).toEqual(['cmd 9', 'cmd 11', 'cmd 13'])
    expect(p.earlier).toBe(4) // 1, 3, 5, 7
  })

  it('treats a missing log as empty and a non-finite until as "the newest"', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-page-none-'))
    expect(readPermissionAuditPage(path.join(dir, 'permissions.jsonl'))).toEqual({ entries: [], earlier: 0 })
    const file = setup()
    expect(subjects(readPermissionAuditPage(file, { limit: 1, until: Number.NaN }))).toEqual(['cmd 19'])
  })
})
