// Lazy highlighting front-end. BL-011: tokens are computed in a Web Worker (highlight.worker.ts)
// and cached here; if the worker can't start the same code runs in-thread.
import type { DiffLine } from '@ode/client'
import { LANGS, type Tok } from './shiki'
import { createWorkClient, type WorkerLike } from './work'
import type { Range } from './worddiff'

export type { Tok } from './shiki'

const ALIAS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', mts: 'typescript', cts: 'typescript',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', py: 'python', yml: 'yaml', md: 'markdown', rs: 'rust',
  htm: 'html', jsonc: 'json', patch: 'diff', golang: 'go',
}

/** Canonical grammar name for a fence label or file extension, or undefined if we don't ship it. */
export function normalizeLang(l?: string): string | undefined {
  if (!l) return undefined
  const k = l.toLowerCase().trim()
  const n = ALIAS[k] ?? k
  return LANGS.includes(n) ? n : undefined
}

export const langFromPath = (p?: string) => normalizeLang(p?.split(/[\\/]/).pop()?.split('.').slice(1).pop())

let client: ReturnType<typeof createWorkClient> | undefined
function work() {
  client ??= createWorkClient(
    typeof Worker === 'undefined'
      ? undefined
      : () => new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module', name: 'highlight' }) as unknown as WorkerLike,
  )
  return client
}

const cache = new Map<string, Tok[][]>()
const inflight = new Map<string, Promise<Tok[][] | null>>()

/** Tokenize code into lines of colored tokens; resolves null for unknown languages. */
export function tokenize(code: string, lang?: string): Promise<Tok[][] | null> {
  const l = normalizeLang(lang)
  if (!l) return Promise.resolve(null)
  const key = `${l}\u0000${code}`
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  let p = inflight.get(key)
  if (!p) {
    p = work()
      .run({ kind: 'tokens', code, lang: l })
      .then((r) => {
        inflight.delete(key)
        // diagnostics for the perf harness: which path tokenized (worker or in-thread fallback)
        if (typeof document !== 'undefined') document.documentElement.dataset.highlight = work().usingWorker ? 'worker' : 'inline'
        if (!r.ok || !r.tokens) return null
        if (cache.size > 300) cache.delete(cache.keys().next().value!)
        cache.set(key, r.tokens)
        return r.tokens
      })
    inflight.set(key, p)
  }
  return p
}

/** Below this many changed lines word pairing is cheap enough to do synchronously. */
export const SYNC_PAIRS = 40

/** Word-diff pairing for a big diff, off the main thread. */
export async function pairsAsync(lines: DiffLine[]): Promise<Map<number, Range[]>> {
  const r = await work().run({ kind: 'pairs', lines })
  return new Map(r.ok ? r.pairs : [])
}
