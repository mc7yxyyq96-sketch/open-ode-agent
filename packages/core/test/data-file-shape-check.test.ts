// keepUnreadableJson(file, now, check): valid JSON that is not the shape a store writes is kept like a file that does not parse
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { keepUnreadableJson } from '../src/data-file-keep'

const at = new Date('2026-11-12T10:53:00Z')
const isList = (d: unknown) => (Array.isArray(d) ? undefined : 'not a list')

describe('keepUnreadableJson with a shape check', () => {
  it('keeps valid JSON the check rejects (with its reason), leaves accepted JSON alone, still keeps text that does not parse', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-file-shape-'))
    const f = path.join(dir, 'x.json')
    fs.writeFileSync(f, '{"a":1}')
    expect(keepUnreadableJson(f, at, isList)).toEqual({ movedTo: `${f}.unreadable-20261112-105300`, reason: 'not a list' })
    expect(fs.readFileSync(`${f}.unreadable-20261112-105300`, 'utf8')).toBe('{"a":1}')
    expect(fs.existsSync(f)).toBe(false)
    fs.writeFileSync(f, '[1]')
    expect(keepUnreadableJson(f, at, isList)).toBeUndefined()
    fs.writeFileSync(f, '[1')
    expect(keepUnreadableJson(f, at, isList)?.movedTo).toBe(`${f}.unreadable-20261112-105300-2`)
    fs.writeFileSync(f, '{"a":1}')
    expect(keepUnreadableJson(f, at)).toBeUndefined() // without a check any JSON is fine, as before
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
