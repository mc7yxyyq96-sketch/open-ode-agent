// BL-115e slice 3: read WebSearch / WebFetch output back for the chat (pure, unit-tested)

export interface WebResultView {
  title: string
  url: string
  site: string
  snippet: string
  age?: string
}

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** WebSearch output → result list (undefined when it isn't a result list, e.g. an error or "No results") */
export function parseWebResults(output: string): { count: number; engine: string; results: WebResultView[] } | undefined {
  const head = /^(\d+) results? for "[\s\S]*?" from ([^:\n]+):\n<web-content untrusted="true">\n/.exec(output)
  if (!head) return undefined
  const end = output.indexOf('\n</web-content>', head[0].length)
  const body = output.slice(head[0].length, end < 0 ? undefined : end)
  const results: WebResultView[] = []
  for (const block of body.split(/\n\n(?=\d+\. )/)) {
    const lines = block.split('\n')
    const title = /^\d+\. (.*)$/.exec(lines[0] ?? '')?.[1]
    const url = lines[1]?.trim()
    if (!title || !url || !/^https?:\/\//i.test(url)) continue
    let rest = lines.slice(2).map((l) => l.trim())
    const age = /^\((.*)\)$/.exec(rest[0] ?? '')?.[1]
    if (age) rest = rest.slice(1)
    results.push({ title, url, site: siteOf(url), snippet: rest.join(' ').trim(), ...(age ? { age } : {}) })
  }
  return results.length ? { count: Number(head[1]), engine: head[2].trim(), results } : undefined
}

/** WebFetch output → title, address, length, which part came through, and the page text inside the fence */
export interface WebPageView {
  title?: string
  url: string
  site: string
  chars: number
  /** first character shown (0 unless the agent asked for a later part) */
  from: number
  /** one past the last character shown */
  to: number
  needsScript?: boolean
  /** nothing readable came through (BL-135: also a JavaScript-only page the check didn't catch) */
  empty?: boolean
  text: string
}

const FENCE = '<web-content untrusted="true">\n'

export function parseWebPage(output: string): WebPageView | undefined {
  const m = /^Title: (.*)\nURL: (.*)\nLength: (\d+) characters(?: \(showing from (\d+)\))?/.exec(output)
  if (!m) return undefined
  const js = /^Note: this page builds its content with JavaScript/m.test(output)
  const a = output.indexOf(FENCE)
  const b = output.lastIndexOf('\n</web-content>')
  let text = a >= 0 ? output.slice(a + FENCE.length, b > a ? b : undefined) : ''
  const blank = /^\((the page has no readable text|no readable text without JavaScript)/.test(text)
  if (blank) text = ''
  const chars = Number(m[3])
  const from = m[4] ? Number(m[4]) : 0
  return {
    ...(m[1] && m[1] !== '(none)' ? { title: m[1] } : {}),
    url: m[2],
    site: siteOf(m[2]),
    chars,
    from,
    // the whole page unless a later part was asked for or the tool says more is left
    to: from || /\n\[\d+ more characters/.test(output) ? Math.min(chars, from + text.length) : chars,
    ...(js ? { needsScript: true } : {}),
    ...(blank || chars === 0 ? { empty: true } : {}),
    text,
  }
}

/** "12.3k" style size for page lengths */
export const charsLabel = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
