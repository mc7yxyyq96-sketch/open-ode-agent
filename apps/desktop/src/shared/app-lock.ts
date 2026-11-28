// AL-a 应用锁: pure rules shared by main (the source of truth), preload and the renderer. Clean-room — the idea
// (lock the app while you step away) is Yan Agent 2.0 RC3's 密码保护; the design here is our own:
//  - the password never leaves the main process (scrypt + per-install salt, constant-time compare);
//  - wrong tries back off (5 free, then 30 s doubling to 15 min) and the wait survives a restart;
//  - locks itself: at launch, after N idle minutes (system idle time, not just this window), when the computer
//    locks its screen or goes to sleep;
//  - while locked the window shows nothing of your chats (content hidden + inert, title reset) and OS
//    notifications say only that something happened.
// It's a privacy screen, not encryption: the files on disk stay readable to anyone with this account (we say so).

export const PASSWORD_MIN = 4
export const PASSWORD_MAX = 128
export const IDLE_CHOICES = [0, 1, 5, 10, 15, 30, 60] as const // minutes; 0 = never
export const DEFAULT_IDLE = 10
export const FREE_TRIES = 5
export const BACKOFF_FIRST_MS = 30_000
export const BACKOFF_MAX_MS = 15 * 60_000
/** the in-app shortcut, Electron accelerator style (⌘⌥L on macOS, Ctrl+Alt+L elsewhere) */
export const LOCK_ACCELERATOR = 'CmdOrCtrl+Alt+L'

export type AppLockSettings = { idleMinutes: number; lockOnSleep: boolean }
export type AppLockState = {
  /** a password is set */
  enabled: boolean
  locked: boolean
  idleMinutes: number
  lockOnSleep: boolean
  /** epoch ms until which tries are refused (0 = may try now) */
  waitUntil: number
  /** wrong tries since the last right one */
  fails: number
}
export type AppLockError = 'short' | 'long' | 'mismatch' | 'wrong' | 'wait' | 'not-set' | 'already-set' | 'bad'
export type AppLockResult = { ok: true; state: AppLockState } | { ok: false; error: AppLockError; state: AppLockState }

export type AppLockRequest =
  | { op: 'set'; password: string; confirm: string; idleMinutes?: number; lockOnSleep?: boolean }
  | { op: 'change'; current: string; password: string; confirm: string }
  | { op: 'remove'; current: string }
  | { op: 'settings'; idleMinutes?: number; lockOnSleep?: boolean }
  | { op: 'lock' }
  | { op: 'unlock'; password: string }

export function passwordProblem(password: string, confirm: string): AppLockError | null {
  const n = [...password].length
  if (n < PASSWORD_MIN) return 'short'
  if (n > PASSWORD_MAX) return 'long'
  if (password !== confirm) return 'mismatch'
  return null
}

export function normIdle(v: unknown, fallback = DEFAULT_IDLE): number {
  return typeof v === 'number' && (IDLE_CHOICES as readonly number[]).includes(v) ? v : fallback
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length <= PASSWORD_MAX * 4
const optIdle = (v: unknown) => v === undefined || (typeof v === 'number' && (IDLE_CHOICES as readonly number[]).includes(v))
const optBool = (v: unknown) => v === undefined || typeof v === 'boolean'

/** what the renderer may send; anything else (extra keys included) is refused */
export function parseAppLockRequest(v: unknown): AppLockRequest | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const keys = Object.keys(o).sort().join(',')
  switch (o.op) {
    case 'set':
      if (!str(o.password) || !str(o.confirm) || !optIdle(o.idleMinutes) || !optBool(o.lockOnSleep)) return null
      if (!/^confirm,(idleMinutes,)?(lockOnSleep,)?op,password$/.test(keys)) return null
      return { op: 'set', password: o.password, confirm: o.confirm, idleMinutes: o.idleMinutes as number | undefined, lockOnSleep: o.lockOnSleep as boolean | undefined }
    case 'change':
      if (keys !== 'confirm,current,op,password' || !str(o.current) || !str(o.password) || !str(o.confirm)) return null
      return { op: 'change', current: o.current, password: o.password, confirm: o.confirm }
    case 'remove':
      if (keys !== 'current,op' || !str(o.current)) return null
      return { op: 'remove', current: o.current }
    case 'settings':
      if (!/^(idleMinutes,)?(lockOnSleep,)?op$/.test(keys) || !optIdle(o.idleMinutes) || !optBool(o.lockOnSleep)) return null
      return { op: 'settings', idleMinutes: o.idleMinutes as number | undefined, lockOnSleep: o.lockOnSleep as boolean | undefined }
    case 'lock':
      return keys === 'op' ? { op: 'lock' } : null
    case 'unlock':
      if (keys !== 'op,password' || !str(o.password)) return null
      return { op: 'unlock', password: o.password }
    default:
      return null
  }
}

/** after `fails` wrong tries in a row: how long to refuse further tries (0 = none) */
export function backoffMs(fails: number): number {
  if (fails < FREE_TRIES) return 0
  return Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (fails - FREE_TRIES))
}

/** should an unlocked, password-protected app lock now, given the system idle seconds? */
export function idleShouldLock(s: { enabled: boolean; locked: boolean; idleMinutes: number }, idleSeconds: number): boolean {
  return s.enabled && !s.locked && s.idleMinutes > 0 && idleSeconds >= s.idleMinutes * 60
}

/** how often main checks idle time: often enough to lock within ~10 % of the chosen time, at most every 30 s */
export function idlePollMs(idleMinutes: number): number {
  if (idleMinutes <= 0) return 0
  return Math.max(5_000, Math.min(30_000, idleMinutes * 6_000))
}

/** "1:05" style wait text for the lock screen */
export function waitText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** a notification shown while locked says only that something happened */
export function lockedNotification(locale: 'en' | 'zh-CN', product: string): { title: string; body: string } {
  return locale === 'zh-CN' ? { title: product, body: '有新动态。解锁后查看。' } : { title: product, body: 'Something new. Unlock to see it.' }
}

export function lockShortcutLabel(platform: string): string {
  return platform === 'darwin' ? '⌘⌥L' : 'Ctrl+Alt+L'
}

/** matches the in-app lock shortcut on a keydown */
export function isLockShortcut(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, platform: string): boolean {
  const mod = platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  // with Alt held macOS turns L into ¬, so the physical key is checked too
  return mod && e.altKey && !e.shiftKey && (e.code === 'KeyL' || e.key.toLowerCase() === 'l')
}
