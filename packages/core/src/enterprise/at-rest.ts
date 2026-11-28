/**
 * Encryption at rest for local data (chat content, titles, checkpoints, memory, audit lines).
 *
 * AES-256-GCM with a random 12-byte IV per value; sealed text is `enc1:<base64(iv | tag | ciphertext)>`.
 * Values without the prefix are read as plain text, so data written before encryption was turned on stays readable
 * and is re-written encrypted the next time it changes.
 *
 * The data key (32 random bytes) comes from, in order:
 *  - `ODE_DATA_KEY` (base64 or hex; for servers and CI where a secret store injects it),
 *  - `<dir>/data.key`, wrapped by the OS keychain when the host provides a wrapper (the desktop uses Electron
 *    safeStorage: Keychain / DPAPI / libsecret), else a plain 0600 file (CLI). A plain key file protects copies of
 *    the database (backups, sync folders) but not against other programs running as the same user.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const SEALED_PREFIX = 'enc1:'
const BLOB_MAGIC = Buffer.from('ODE1')

export class FieldCipher {
  private readonly key: Buffer
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('data key must be 32 bytes')
    this.key = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), 'ode-agent field encryption v1', 32))
  }

  private sealBytes(plain: Buffer): Buffer {
    const iv = crypto.randomBytes(12)
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const body = Buffer.concat([c.update(plain), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), body])
  }

  private openBytes(sealed: Buffer): Buffer {
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, sealed.subarray(0, 12))
    d.setAuthTag(sealed.subarray(12, 28))
    return Buffer.concat([d.update(sealed.subarray(28)), d.final()])
  }

  seal(text: string): string {
    return SEALED_PREFIX + this.sealBytes(Buffer.from(text, 'utf8')).toString('base64')
  }

  /** Open a sealed value; plain (legacy) text is returned as is. Throws when the value was sealed with another key. */
  open(value: string): string {
    if (!value.startsWith(SEALED_PREFIX)) return value
    return this.openBytes(Buffer.from(value.slice(SEALED_PREFIX.length), 'base64')).toString('utf8')
  }

  sealBuffer(data: Buffer): Buffer {
    return Buffer.concat([BLOB_MAGIC, this.sealBytes(data)])
  }

  openBuffer(data: Buffer): Buffer {
    return data.subarray(0, 4).equals(BLOB_MAGIC) ? this.openBytes(data.subarray(4)) : data
  }
}

export const isSealed = (v: unknown): v is string => typeof v === 'string' && v.startsWith(SEALED_PREFIX)

// ---------- process-wide cipher ----------

let active: FieldCipher | undefined

/** Set (or clear) the cipher used by the session store, memory files and the audit log in this process. */
export function setDataCipher(c: FieldCipher | undefined): void {
  active = c
}
export const dataCipher = (): FieldCipher | undefined => active

/** Seal with the active cipher (identity when encryption is off). */
export const sealText = (s: string): string => (active ? active.seal(s) : s)
/** Open with the active cipher (plain text passes through). */
export function openText(s: string): string {
  if (!isSealed(s)) return s
  if (!active) throw new DataKeyUnavailableError('this data is encrypted and no data key is loaded')
  return active.open(s)
}

/** Read a JSON file that may be sealed as a whole. */
export const readSealedJson = (file: string): any => JSON.parse(openText(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))

export class DataKeyUnavailableError extends Error {
  readonly code = 'ODE_DATA_KEY_UNAVAILABLE'
}

// ---------- key ----------

export interface KeyWrapper {
  /** short name for status pages: 'electron-safeStorage', … */
  name: string
  encrypt(plain: Buffer): Buffer
  decrypt(wrapped: Buffer): Buffer
}

export interface DataKeyStatus {
  source: 'env' | 'file-wrapped' | 'file-plain'
  file?: string
  wrapper?: string
}

function parseKey(raw: string): Buffer {
  const s = raw.trim()
  const b = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64')
  if (b.length !== 32) throw new Error('ODE_DATA_KEY must be 32 bytes (64 hex characters or base64)')
  return b
}

/** Load the data key, creating `<dir>/data.key` on first use. */
export function loadOrCreateDataKey(o: { dir: string; wrapper?: KeyWrapper; env?: NodeJS.ProcessEnv }): { key: Buffer; status: DataKeyStatus } {
  const env = o.env ?? process.env
  if (env.ODE_DATA_KEY?.trim()) return { key: parseKey(env.ODE_DATA_KEY), status: { source: 'env' } }
  const file = path.join(o.dir, 'data.key')
  if (fs.existsSync(file)) {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { v: number; wrapped?: string; wrappedBy?: string; key?: string }
    if (rec.wrapped) {
      if (!o.wrapper) throw new DataKeyUnavailableError(`${file} is protected by ${rec.wrappedBy ?? 'the OS keychain'} and can only be opened by the app that wrote it`)
      return { key: o.wrapper.decrypt(Buffer.from(rec.wrapped, 'base64')), status: { source: 'file-wrapped', file, wrapper: o.wrapper.name } }
    }
    if (!rec.key) throw new Error(`${file} holds no key`)
    const key = Buffer.from(rec.key, 'base64')
    // an OS keychain became available: wrap the existing key in place
    if (o.wrapper) writeKeyFile(file, { v: 1, wrapped: o.wrapper.encrypt(key).toString('base64'), wrappedBy: o.wrapper.name })
    return { key, status: o.wrapper ? { source: 'file-wrapped', file, wrapper: o.wrapper.name } : { source: 'file-plain', file } }
  }
  const key = crypto.randomBytes(32)
  writeKeyFile(file, o.wrapper ? { v: 1, wrapped: o.wrapper.encrypt(key).toString('base64'), wrappedBy: o.wrapper.name } : { v: 1, key: key.toString('base64') })
  return { key, status: o.wrapper ? { source: 'file-wrapped', file, wrapper: o.wrapper.name } : { source: 'file-plain', file } }
}

function writeKeyFile(file: string, rec: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(rec)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
}
