import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ConnectionKeys } from '@ode/core'
import { applyKeyMessage, keyMessageAck } from '../src'

const tmps: string[] = []
const _makeHome = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-key-unlock-srv-'))
  tmps.push(dir)
  return dir
}

afterEach(() => {
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('Phase 5 key-unlock propagation in @ode/server', () => {
  it('applyKeyMessage triggers onChange on connection-keys and connection-key and builds keyMessageAck when seq is provided', () => {
    // Arrange
    const keys: ConnectionKeys = new Map()
    const onChange = vi.fn()

    // Act & Assert: unrelated message
    expect(applyKeyMessage(keys, { type: 'stop' }, onChange)).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    expect(keyMessageAck({ type: 'connection-keys', keys: {} })).toBeUndefined()

    // Act & Assert: bulk connection-keys with seq
    const bulkMsg = {
      type: 'connection-keys',
      keys: { c_local: 'local-tok-1234567890abcdef', c_1111111111: 'sk-ant-1234567890abcdef' },
      seq: 7,
    }
    expect(applyKeyMessage(keys, bulkMsg, onChange)).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(keys.get('c_local')).toBe('local-tok-1234567890abcdef')
    expect(keys.get('c_1111111111')).toBe('sk-ant-1234567890abcdef')
    expect(keyMessageAck(bulkMsg)).toEqual({ type: 'connection-keys-ack', seq: 7 })

    // Act & Assert: single connection-key set & clear
    const singleSet = { type: 'connection-key', id: 'c_2222222222', key: 'sk-proj-1234567890abcdef', seq: 8 }
    expect(applyKeyMessage(keys, singleSet, onChange)).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(keys.get('c_2222222222')).toBe('sk-proj-1234567890abcdef')
    expect(keyMessageAck(singleSet)).toEqual({ type: 'connection-keys-ack', seq: 8 })

    const singleClear = { type: 'connection-key', id: 'c_2222222222', key: null, seq: 9 }
    expect(applyKeyMessage(keys, singleClear, onChange)).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(keys.has('c_2222222222')).toBe(false)
    expect(keyMessageAck(singleClear)).toEqual({ type: 'connection-keys-ack', seq: 9 })
  })

})
