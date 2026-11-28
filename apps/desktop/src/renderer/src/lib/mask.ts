// INV-7h: the desktop's display masking — core's redactDisplay (the same rules as the bell) for
// commands and text shown in the chat's command cards, tool lines, background jobs and system notifications.
// Display only: the command the model sent, its copy button and what is stored keep the real text. The renderer has
// no process.env, so only the rules run here (names / key formats / flags); the server masks its own views.
// INV-7i: + tool output (`maskOutput`: a Read of `.env` too) and the agents' replies (`maskReply`: key formats only, no
// guessing, so ordinary code stays as written), and the keys only the vault knows: the server's salted hashes
// (`/api/secret-hints`, `setSecretHints`) — a word of a hinted length whose hash matches is masked; no value is sent.
import { redactDisplay } from '@ode/core/redact-display'
import { REDACTED } from '@ode/core/redact'
import { redactOutput, redactReply } from '@ode/core/redact-kinds'
import { sha256Hex } from './sha256'

export interface SecretHints {
  salt: string
  lengths: number[]
  hashes: string[]
}
const NO_ENV = {}
let hints: { salt: string; lengths: Set<number>; hashes: Set<string> } | undefined
const seen = new Map<string, boolean>()
/** the server's hints (replaces the last ones; empty = none) */
export function setSecretHints(h: SecretHints | undefined): void {
  seen.clear()
  hints = h?.hashes.length ? { salt: h.salt, lengths: new Set(h.lengths), hashes: new Set(h.hashes) } : undefined
}
const WORD = /[^\s"'`,;(){}[\]<>|&]+/g
const hinted = (w: string) => {
  if (!hints?.lengths.has(w.length)) return false
  let v = seen.get(w)
  if (v === undefined) {
    v = hints.hashes.has(sha256Hex(hints.salt + w))
    if (seen.size > 5000) seen.clear()
    seen.set(w, v)
  }
  return v
}
/** a word, or what follows `NAME=` / `name:` in it, that the server says is a key */
export function hideHinted(text: string): string {
  if (!hints || !text) return text
  return text.replace(WORD, (w) => {
    if (hinted(w)) return REDACTED
    const parts = w.split(/([=:])/)
    if (parts.length === 1) return w
    let hit = false
    const out = parts.map((p) => (p !== '=' && p !== ':' && hinted(p) ? ((hit = true), REDACTED) : p))
    return hit ? out.join('') : w
  })
}

/** a shell command, masked (`DEPLOY_TOKEN=… ./x` → `DEPLOY_TOKEN=[REDACTED] ./x`, `--password …`, key formats) */
export const maskCommand = (s: string): string => (s ? hideHinted(redactDisplay(s, { kind: 'command', env: NO_ENV }).text) : s)
/** any other text, masked (key formats, `NAME=value` lines) */
export const maskText = (s: string): string => (s ? hideHinted(redactDisplay(s, { env: NO_ENV }).text) : s)
/** INV-7i: a tool's output (a Read of `.env` too) — dotenv / quoted config values under a secret name, key formats and
 * hinted keys; a numbered Read line keeps its number; ordinary code is left as written */
export const maskOutput = (s: string): string => (s ? hideHinted(redactOutput(s, { env: NO_ENV })) : s)
/** INV-7i: an agent's reply (Markdown, code): only well-known key formats and hinted keys — never a guess */
export const maskReply = (s: string): string => (s ? hideHinted(redactReply(s, { env: NO_ENV })) : s) // INV-7j: the rules now in core (redact-kinds)
/** load (or reload) the hints from the server; a failure keeps the rules-only masking */
let hintsFrom: { secretHints(): Promise<SecretHints> } | undefined
export const loadSecretHints = (c: { secretHints(): Promise<SecretHints> }): Promise<void> => ((hintsFrom = c), c.secretHints().then(setSecretHints, () => {}))
/** INV-7j: a key was just saved (a `secrets` activity line) — reload the hints from the same server, no restart needed */
export const reloadSecretHints = (): Promise<void> => (hintsFrom ? loadSecretHints(hintsFrom) : Promise.resolve())
