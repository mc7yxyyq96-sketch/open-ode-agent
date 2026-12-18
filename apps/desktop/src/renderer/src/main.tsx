import './theme/tokens.css'
import './styles.css'
import './ui-simple.css'
import './ui/fold-workspace.css'
import './ui/fold-preferences.css'
import './ui/fold-system.css'
import './ui/fold-surfaces.css'
import './ui/fold-panels.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { prefetchPages } from './ui/LazyPages'
import { AppLockHost, LOCK_ROOT_ID } from './ui/AppLock'
import { getLocale, subscribeLocale } from './i18n'

// lets CSS make room for traffic lights / caption buttons and mark drag regions
document.documentElement.dataset.chrome = window.agent?.chrome ?? 'linux'

// the app menu and native dialogs (main process) follow the UI language
const syncNativeLocale = () => void window.agent?.setLocale?.(getLocale())?.catch(() => {})
syncNativeLocale()
subscribeLocale(syncNativeLocale)

// window errors go to the local crash log (the main process drops them unless the user turned it on)
const report = (kind: string, e: unknown, fallback: string) => {
  const err = e instanceof Error ? e : undefined
  void window.agent?.diagnostics?.report({ kind, message: err?.message ?? (typeof e === 'string' ? e : fallback), stack: err?.stack })?.catch(() => {})
}
window.addEventListener('error', (e) => report('error', e.error, e.message || 'Script error'))
window.addEventListener('unhandledrejection', (e) => report('unhandled rejection', e.reason, String(e.reason)))

createRoot(document.getElementById('root')!).render(<App />)

// 应用锁: the lock screen is its own root beside #root, so locking hides the app without unmounting it
if (window.agent?.appLock) {
  const lockRoot = document.createElement('div')
  lockRoot.id = LOCK_ROOT_ID
  document.body.appendChild(lockRoot)
  createRoot(lockRoot).render(<AppLockHost />)
}

// once the first screen is up, load the page/dialog chunks in the background so their first open is instant
const idle = (f: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 1500))
setTimeout(() => idle(() => void prefetchPages()), 1500)
