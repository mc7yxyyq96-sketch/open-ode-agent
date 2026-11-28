/**
 * BL-050a: connection keys encrypted with the OS keychain (Electron safeStorage) in one file under
 * userData. The renderer can set or clear a key but never read one back; decrypted keys go only to
 * the agent server process. The cipher is injected so this module is testable without Electron.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface Cipher {
  available(): boolean
  /** 'keychain' (macOS Keychain, Windows DPAPI, libsecret/kwallet) or 'weak' (Linux basic_text fallback) */
  strength(): 'keychain' | 'weak'
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

export interface KeyVault {
  /** setAside: the damaged key file was kept under this name (file name only) next to the new one; keys have to be entered again */
  status(): { available: boolean; strength: 'keychain' | 'weak'; setAside?: string }
  set(id: string, key: string): void
  clear(id: string): void
  /** ids with a stored key */
  ids(): string[]
  /** decrypted keys for the server; entries that fail to decrypt are skipped */
  all(): Record<string, string>
}

// c_… = provider connections; cx_… = keys of the keyed MCP presets (GitHub, Brave Search as cx_web, Slack as cx_slack_*)
const ID_RE = /^(c_[0-9a-f]{6,20}|cx_(github|web|slack_[a-z0-9]{1,24}))$/

const keysOf = (j: any): Record<string, string> | undefined => (j && typeof j === 'object' && j.keys && typeof j.keys === 'object' && !Array.isArray(j.keys) ? j.keys : undefined)

/**
 * A key file that has text in it but no readable `keys` (a disk error, a sync tool's half copy, a hand edit) used to
 * read as "no keys", and the next key saved wrote the file from that, so every other saved key was gone for good.
 * Such a file is renamed to `<file>.unreadable-<time>` (never deleted; a later bad file never replaces one kept) when
 * the vault opens and again just before each write; the returned file name is shown on the Connections page.
 */
export function keepUnreadableKeyFile(file: string, now = new Date()): string | undefined {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  if (!text.trim()) return undefined
  try {
    if (keysOf(JSON.parse(text))) return undefined
  } catch {}
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  let movedTo = `${file}.unreadable-${stamp}`
  for (let n = 2; fs.existsSync(movedTo); n++) movedTo = `${file}.unreadable-${stamp}-${n}`
  try {
    fs.renameSync(file, movedTo)
  } catch {
    return undefined
  }
  return path.basename(movedTo)
}

export function createKeyVault(file: string, cipher: Cipher, now: () => Date = () => new Date()): KeyVault {
  let setAside = keepUnreadableKeyFile(file, now())
  const read = (): Record<string, string> => {
    try {
      return keysOf(JSON.parse(fs.readFileSync(file, 'utf8'))) ?? {}
    } catch {
      return {}
    }
  }
  const write = (keys: Record<string, string>) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    setAside = keepUnreadableKeyFile(file, now()) ?? setAside
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, keys }), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }
  return {
    status: () => ({ available: cipher.available(), strength: cipher.strength(), ...(setAside ? { setAside } : {}) }),
    set(id, key) {
      if (!ID_RE.test(id)) throw new Error('invalid connection id')
      const k = key.trim()
      // API keys never contain spaces
      if (!k || k.length > 4096 || /\s/.test(k)) throw new Error('that does not look like an API key')
      if (!cipher.available()) throw new Error('the OS keychain is not available; use an environment variable instead')
      write({ ...read(), [id]: cipher.encrypt(k).toString('base64') })
    },
    clear(id) {
      const keys = read()
      if (!(id in keys)) return
      delete keys[id]
      write(keys)
    },
    ids: () => Object.keys(read()),
    all() {
      const out: Record<string, string> = {}
      if (!cipher.available()) return out
      for (const [id, enc] of Object.entries(read())) {
        try {
          out[id] = cipher.decrypt(Buffer.from(enc, 'base64'))
        } catch {
          // a key from another machine/user can't be decrypted; the UI shows it as missing
        }
      }
      return out
    },
  }
}
