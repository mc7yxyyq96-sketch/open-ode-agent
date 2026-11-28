// The app window only talks to the local agent server on 127.0.0.1 (and, in development, the Vite dev server).
// Every other request the page makes — a remote font, an image in a message, a tracking pixel — is cancelled.
// Links the user clicks still open in the system browser (shell.openExternal, not a request from the page).
export function isLoopbackRequest(raw: string, devRendererUrl?: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol === 'file:' || u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'devtools:' || u.protocol === 'chrome-extension:') return true
  if (devRendererUrl) {
    try {
      if (u.origin === new URL(devRendererUrl).origin) return true
    } catch {}
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ws:' && u.protocol !== 'wss:') return false
  return u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === 'localhost'
}
