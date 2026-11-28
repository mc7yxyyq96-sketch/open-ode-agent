import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createKeyVault, type Cipher } from '../src/main/key-vault'
import { createKeyUnlockController, type UnlockableWindow } from '../src/main/key-unlock'
import { createServerSupervisor, type SupervisedChild } from '../src/main/server-supervisor'

const tmps: string[] = []
const makeTmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'p5-key-unlock-main-'))
  tmps.push(d)
  return d
}

afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true })
})

class FakeChild extends EventEmitter implements SupervisedChild {
  killed = false
  sent: any[] = []
  autoAck = true
  constructor(readonly pid: number) {
    super()
  }
  postMessage(message: any): void {
    this.sent.push(message)
    if (this.autoAck && typeof message?.seq === 'number' && (message?.type === 'connection-keys' || message?.type === 'connection-key')) {
      queueMicrotask(() => {
        if (!this.killed) this.emit('message', { type: 'connection-keys-ack', seq: message.seq })
      })
    }
  }
  kill(): boolean {
    this.killed = true
    return true
  }
}

function makeFakeWindow(destroyed = false): UnlockableWindow & { events: string[] } {
  const events: string[] = []
  return {
    events,
    isDestroyed: () => destroyed,
    webContents: {
      isDestroyed: () => destroyed,
      send: (ch: string) => {
        events.push(ch)
      },
    },
  }
}

describe('Phase 5 desktop main key-unlock & causal server sync', () => {
  it('serverSupervisor.syncKeys and syncKey await connection-keys-ack from agent-server and handle pre-ready buffering', async () => {
    // Arrange
    const children: FakeChild[] = []
    let currentKeys: Record<string, string> = {}
    const sup = createServerSupervisor({
      spawn: () => {
        const c = new FakeChild(5000 + children.length)
        children.push(c)
        return c
      },
      loadKeys: () => currentKeys,
    })

    // Act: start server, call syncKeys BEFORE child emits 'ready'
    const startP = sup.start()
    currentKeys = { c_5ab5c0: 'sub-tok-1' }
    const syncBeforeReady = sup.syncKeys(currentKeys)

    // Emit ready -> supervisor sends initial loadKeys(), then syncKeys sends seq + awaits ack
    children[0]!.emit('message', { type: 'ready', url: 'http://127.0.0.1:4310', token: 'tok-a' })
    await expect(startP).resolves.toEqual({ url: 'http://127.0.0.1:4310', token: 'tok-a' })
    await expect(syncBeforeReady).resolves.toBe(true)

    expect(children[0]!.sent[0]).toEqual({ type: 'connection-keys', keys: { c_5ab5c0: 'sub-tok-1' } })
    expect(children[0]!.sent.some((m) => m.type === 'connection-keys' && typeof m.seq === 'number')).toBe(true)

    // Act: syncKey waits for ack
    await expect(sup.syncKey('c_1111111111', 'sk-ant-xyz')).resolves.toBe(true)
    expect(children[0]!.sent.some((m) => m.type === 'connection-key' && m.id === 'c_1111111111' && m.key === 'sk-ant-xyz' && typeof m.seq === 'number')).toBe(true)
  })

  it('waits for sidecars before unlocking, delivers keys to server BEFORE broadcasting keys:changed, and deduplicates concurrent unlocks', async () => {
    // Arrange
    const dir = makeTmp()
    let decryptCalls = 0
    const cipher: Cipher = {
      available: () => true,
      strength: () => 'keychain',
      encrypt: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decrypt: (b) => {
        decryptCalls++
        const raw = b.toString('utf8')
        if (!raw.startsWith('enc:')) throw new Error('bad cipher')
        return raw.slice(4)
      },
    }
    const vault = createKeyVault(join(dir, 'connection-keys.json'), cipher)
    vault.set('c_5ab5c0', 'sub-tok-live')
    vault.set('c_1111111111', 'sk-ant-live')

    const order: string[] = []
    let releaseSidecars!: () => void
    const sidecarsGate = new Promise<void>((res) => {
      releaseSidecars = () => {
        order.push('sidecars-settled')
        res()
      }
    })

    const liveWin = makeFakeWindow(false)
    const deadWin = makeFakeWindow(true)
    liveWin.webContents.send = (ch: string) => {
      order.push(`win:${ch}`)
      liveWin.events.push(ch)
    }

    const ctl = createKeyUnlockController({
      vault: () => vault,
      awaitSidecars: () => sidecarsGate,
      syncKeys: async (keys) => {
        order.push(`server-sync:${Object.keys(keys).sort().join(',')}`)
        return true
      },
      syncKey: async (id, k) => {
        order.push(`server-key:${id}:${k ? 'set' : 'clear'}`)
        return true
      },
      syncMausbot: async () => {
        order.push('mausbot-sync')
      },
      windows: () => [liveWin, deadWin],
    })

    // Before unlock, readKeys() must NOT touch decrypt
    expect(ctl.readKeys()).toEqual({})
    expect(decryptCalls).toBe(0)

    // Act: trigger two concurrent unlock() calls while sidecars are still booting
    const u1 = ctl.unlock()
    const u2 = ctl.unlock()
    await Promise.resolve()
    expect(decryptCalls).toBe(0) // still gated on sidecars!

    releaseSidecars()
    const [r1, r2] = await Promise.all([u1, u2])

    // Assert: decrypted once, server synced strictly BEFORE BrowserWindow received 'keys:changed'
    expect(r1).toEqual({ unlocked: true, count: 2 })
    expect(r2).toEqual({ unlocked: true, count: 2 })
    expect(decryptCalls).toBe(2)
    expect(order.indexOf('sidecars-settled')).toBeLessThan(order.indexOf('server-sync:c_1111111111,c_5ab5c0'))
    expect(order.indexOf('server-sync:c_1111111111,c_5ab5c0')).toBeLessThan(order.indexOf('win:keys:changed'))
    expect(liveWin.events).toEqual(['keys:changed'])
    expect(deadWin.events).toEqual([])
  })

  it('never poisons cachedKeys with {} when user cancels Keychain prompt, allowing a retry unlock() to succeed, and broadcasts on set/clear', async () => {
    // Arrange
    const dir = makeTmp()
    let keychainAllowed = true
    const cipher: Cipher = {
      available: () => true,
      strength: () => 'keychain',
      encrypt: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decrypt: (b) => {
        if (!keychainAllowed) throw new Error('User canceled Keychain dialog')
        return b.toString('utf8').slice(4)
      },
    }
    const vault = createKeyVault(join(dir, 'connection-keys.json'), cipher)
    vault.set('c_5ab5c0', 'sub-tok-retry')

    // Lock keychain for first attempt
    keychainAllowed = false
    const win = makeFakeWindow(false)
    const syncedBatches: Record<string, string>[] = []
    const singleUpdates: Array<{ id: string; key: string | null }> = []

    const ctl = createKeyUnlockController({
      vault: () => vault,
      syncKeys: async (keys) => {
        syncedBatches.push(keys)
        return true
      },
      syncKey: async (id, key) => {
        singleUpdates.push({ id, key })
        return true
      },
      syncMausbot: () => {},
      windows: () => [win],
    })

    // First unlock fails because Keychain dialog was cancelled
    const attempt1 = await ctl.unlock()
    expect(attempt1).toEqual({ unlocked: false, count: 0 })
    expect(syncedBatches).toHaveLength(0)
    expect(win.events).toEqual([])

    // Second unlock succeeds once user allows Keychain — proving {} was NOT permanently cached!
    keychainAllowed = true
    const attempt2 = await ctl.unlock()
    expect(attempt2).toEqual({ unlocked: true, count: 1 })
    expect(syncedBatches).toEqual([{ c_5ab5c0: 'sub-tok-retry' }])
    expect(win.events).toEqual(['keys:changed'])

    // set() and clear() sync server first and broadcast 'keys:changed'
    await ctl.set('c_2222222222', 'sk-openai-new')
    expect(singleUpdates).toContainEqual({ id: 'c_2222222222', key: 'sk-openai-new' })
    expect(ctl.readKeys()).toEqual({ c_5ab5c0: 'sub-tok-retry', c_2222222222: 'sk-openai-new' })
    expect(win.events).toEqual(['keys:changed', 'keys:changed'])

    await ctl.clear('c_2222222222')
    expect(singleUpdates).toContainEqual({ id: 'c_2222222222', key: null })
    expect(ctl.readKeys()).toEqual({ c_5ab5c0: 'sub-tok-retry' })
    expect(win.events).toEqual(['keys:changed', 'keys:changed', 'keys:changed'])
  })

  it('still delivers keys to agent-server on unlock() even if markUnlockedForSync() + readKeys() ran earlier', async () => {
    const dir = makeTmp()
    let decryptCalls = 0
    const cipher: Cipher = {
      available: () => true,
      strength: () => 'keychain',
      encrypt: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decrypt: (b) => (decryptCalls++, b.toString('utf8').slice(4)),
    }
    const vault = createKeyVault(join(dir, 'connection-keys.json'), cipher)
    vault.set('c_5ab5c0', 'sub-tok-early')

    let serverSyncReady = false
    const syncedBatches: Record<string, string>[] = []
    const win = makeFakeWindow(false)
    const ctl = createKeyUnlockController({
      vault: () => vault,
      syncKeys: async (keys) => {
        if (!serverSyncReady) return false
        syncedBatches.push(keys)
        return true
      },
      syncKey: async () => true,
      syncMausbot: () => {},
      windows: () => [win],
    })

    // Simulate MausBot reading keys before unlock() or while server sync wasn't ready
    ctl.markUnlockedForSync()
    expect(ctl.readKeys()).toEqual({ c_5ab5c0: 'sub-tok-early' })
    expect(decryptCalls).toBe(1)

    // First unlock() while serverSyncReady === false returns unlocked: false without re-decrypting Keychain
    const first = await ctl.unlock()
    expect(first).toEqual({ unlocked: false, count: 0 })
    expect(decryptCalls).toBe(1)

    // Next unlock() once serverSyncReady === true delivers cached keys to agent-server & broadcasts keys:changed!
    serverSyncReady = true
    const second = await ctl.unlock()
    expect(second).toEqual({ unlocked: true, count: 1 })
    expect(decryptCalls).toBe(1)
    expect(syncedBatches).toEqual([{ c_5ab5c0: 'sub-tok-early' }])
  })
})
