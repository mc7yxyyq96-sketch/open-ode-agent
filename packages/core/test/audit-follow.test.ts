import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuditTail, appendPermissionAudit, auditEntryKey, rotatedAuditPath, type PermissionAuditEntry } from '../src'

// BL-228: AuditTail follows the permission audit log as it grows (agent permissions log --follow)
const entry = (id: string, extra: Partial<PermissionAuditEntry> = {}): PermissionAuditEntry => ({
  at: new Date(2026, 10, 1, 12, 0, Number(id) % 60).toISOString(),
  sessionId: 's1',
  toolCallId: id,
  tool: 'Bash',
  kind: 'exec',
  subject: `echo ${id}`,
  outcome: 'allowed',
  by: 'rule',
  reason: 'allowed by rule',
  mode: 'default',
  ...extra,
})
let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl228-tail-'))
  file = path.join(dir, 'logs', 'permissions.jsonl')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const ids = (es: PermissionAuditEntry[]) => es.map((e) => e.toolCallId)

describe('AuditTail (BL-228)', () => {
  it('starts at the end, returns only what is appended, and waits for a half-written line', () => {
    appendPermissionAudit({ file }, entry('1'))
    const tail = new AuditTail(file)
    expect(tail.poll()).toEqual([])
    appendPermissionAudit({ file }, entry('2'))
    appendPermissionAudit({ file }, entry('3'))
    expect(ids(tail.poll())).toEqual(['2', '3'])
    expect(tail.poll()).toEqual([])
    // a line split mid-way (even inside a multi-byte character) is kept until its newline arrives
    const line = Buffer.from(JSON.stringify(entry('4', { subject: '删除 build 目录' })) + '\n')
    const cut = line.indexOf(Buffer.from('除')) + 1
    fs.appendFileSync(file, line.subarray(0, cut))
    expect(tail.poll()).toEqual([])
    fs.appendFileSync(file, line.subarray(cut))
    const got = tail.poll()
    expect(ids(got)).toEqual(['4'])
    expect(got[0]!.subject).toBe('删除 build 目录')
    // torn / foreign lines are skipped
    fs.appendFileSync(file, '{oops\n{"hello":1}\n')
    appendPermissionAudit({ file }, entry('5'))
    expect(ids(tail.poll())).toEqual(['5'])
  })

  it('waits for a log that doesn’t exist yet, then reads it from the start', () => {
    const tail = new AuditTail(file)
    expect(tail.poll()).toEqual([])
    appendPermissionAudit({ file }, entry('1'))
    appendPermissionAudit({ file }, entry('2'))
    expect(ids(tail.poll())).toEqual(['1', '2'])
  })

  it('follows a rotation: finishes the old generation, then reads the new file', () => {
    const sink = { file, maxBytes: 700 }
    appendPermissionAudit(sink, entry('1'))
    const tail = new AuditTail(file)
    const seen: string[] = []
    for (let i = 2; i <= 12; i++) {
      appendPermissionAudit(sink, entry(String(i)))
      // poll only every third write, so some writes land in the old file right before it is rotated
      if (i % 3 === 0) seen.push(...ids(tail.poll()))
    }
    seen.push(...ids(tail.poll()))
    expect(fs.existsSync(rotatedAuditPath(file))).toBe(true)
    expect(seen).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])
  })

  it('starts over when the file is truncated or deleted and recreated', () => {
    appendPermissionAudit({ file }, entry('1'))
    appendPermissionAudit({ file }, entry('2'))
    const tail = new AuditTail(file)
    fs.writeFileSync(file, JSON.stringify(entry('3')) + '\n')
    expect(ids(tail.poll())).toEqual(['3'])
    fs.rmSync(file)
    expect(tail.poll()).toEqual([])
    appendPermissionAudit({ file }, entry('4'))
    expect(ids(tail.poll())).toEqual(['4'])
  })

  it('fromStart reads everything; skipOnce drops entries the caller already showed, once', () => {
    appendPermissionAudit({ file }, entry('1'))
    appendPermissionAudit({ file }, entry('2'))
    const tail = new AuditTail(file, { fromStart: true })
    tail.skipOnce([auditEntryKey(entry('1'))])
    expect(ids(tail.poll())).toEqual(['2'])
    // the same entry written again later (a new line) is not dropped any more
    appendPermissionAudit({ file }, entry('1'))
    expect(ids(tail.poll())).toEqual(['1'])
  })
})
