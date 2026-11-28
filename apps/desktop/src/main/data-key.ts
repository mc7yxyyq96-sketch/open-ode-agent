// Local data encryption on the desktop: the 32-byte data key lives in userData/data.key, wrapped by the OS keychain
// (Electron safeStorage: Keychain on macOS, DPAPI on Windows, libsecret/kwallet on Linux). The main process unwraps it
// and hands it to the agent server over parentPort; the renderer never sees it.
// Without a real keychain (Linux 'basic_text'), nothing is sent and the server falls back to its own key file
// (~/.ode/data.key, 0600) — Settings → Security says so.
import { loadOrCreateDataKey, type KeyWrapper } from '../../../../packages/core/src/enterprise/at-rest'

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(s: string): Buffer
  decryptString(b: Buffer): string
}

export function keychainWrapper(s: SafeStorageLike, platform = process.platform): KeyWrapper | undefined {
  if (!s.isEncryptionAvailable()) return undefined
  if (platform === 'linux' && ['basic_text', 'unknown'].includes(s.getSelectedStorageBackend?.() ?? 'unknown')) return undefined
  return {
    name: 'electron-safeStorage',
    encrypt: (plain) => s.encryptString(plain.toString('base64')),
    decrypt: (wrapped) => Buffer.from(s.decryptString(wrapped), 'base64'),
  }
}

/** The data key as base64 for the server, or why there is none. Never throws. */
export function desktopDataKey(userData: string, s: SafeStorageLike, platform = process.platform): { key?: string; note: string } {
  const wrapper = keychainWrapper(s, platform)
  if (!wrapper) return { note: 'no-keychain' }
  try {
    const { key } = loadOrCreateDataKey({ dir: userData, wrapper, env: {} })
    return { key: key.toString('base64'), note: 'keychain' }
  } catch (e) {
    return { note: `unavailable: ${(e as Error).message}` }
  }
}
