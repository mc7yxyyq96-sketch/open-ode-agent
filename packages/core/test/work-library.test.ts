import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { SqliteSessionStore, workLibrary } from '../src'
import { workMemory } from '../src/engine/work-plan'
import { FieldCipher } from '../src/enterprise/at-rest'

it('retrieves an exact old result after reopening encrypted storage and drops it after rewind', () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-library-')))
  const file = path.join(cwd, 'sessions.db')
  const open = () => new SqliteSessionStore(file, { cipher: new FieldCipher(Buffer.alloc(32, 7)) })
  try {
    const source = open()
    let pin: string
    try {
      for (const id of ['from', 'to']) source.create({ id, cwd, model: 'mock', createdAt: new Date().toISOString() })
      for (const [index, summary] of ['Historical supplier quote', 'Updated supplier quote'].entries()) {
        const toolName = 'WorkTeam'
        const toolCallId = 'call_' + index
        const value = JSON.stringify({ version: 1, status: 'done', sessionId: 'from', workId: toolCallId,
          title: 'Quote', summary, sources: [{ ref: 'items.csv' }], tasks: [{ prompt: 'unpublished notes' }] })
        source.append('from',
          { role: 'user', content: 'Compare suppliers.' },
          { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
          { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
      }
      pin = workLibrary(source, 'to', true, { q: 'Historical' }).items[0]!.id
    } finally { source.close() }
    const reopened = open()
    try {
      expect(workMemory(reopened, 'to', pin, false)).toBeUndefined()
      expect(workMemory(reopened, 'to', pin, true)).toEqual({
        title: 'Quote', summary: 'Historical supplier quote', sources: [{ ref: 'items.csv' }],
      })
      expect(workLibrary(reopened, 'to', true, { q: 'unpublished' }).total).toBe(0)
      expect(fs.readFileSync(file).includes('Historical supplier quote')).toBe(false)
      reopened.truncate('from', 2)
      expect(workMemory(reopened, 'to', pin, true)).toBeUndefined()
      expect(workLibrary(reopened, 'to', true).items).toEqual([])
    } finally { reopened.close() }
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
})
