// Local dev-server links in a background job's output (opened in the system browser on click). Pure module.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g

/** http(s) links to this computer's dev servers (localhost, 127.0.0.1, 0.0.0.0, [::1], *.localhost) in order, once each */
export function findLocalUrls(text: string | undefined): string[] {
  if (!text) return []
  const clean = text.replace(ANSI, '')
  const re = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w-]+\.localhost):\d{2,5}(?:\/[^\s'"`<>)\]]*)?/gi
  const out: string[] = []
  for (const m of clean.matchAll(re)) {
    let u = m[0].replace(/[.,;:]+$/, '')
    u = u.replace(/\/\/(0\.0\.0\.0|\[::\])/, '//localhost')
    try {
      u = new URL(u).href
    } catch {
      continue
    }
    if (!out.includes(u)) out.push(u)
  }
  return out
}

/** "localhost:5179", "example.com/docs" — what the tab strip and toasts show. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url
    const path = u.pathname === '/' ? '' : u.pathname
    return `${u.host.replace(/^www\./, '')}${path}${u.search}`.slice(0, 80)
  } catch {
    return url
  }
}
