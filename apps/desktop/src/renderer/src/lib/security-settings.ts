// Security & privacy settings page (enterprise / intranet mode, outbound allowlist, masking, local data encryption):
// the pure parts, kept out of the component so they can be unit-tested.
import type { EnterprisePutBody, EnterpriseResponse } from '@ode/server'

export const MASK_KINDS = ['secret', 'email', 'phone', 'ip', 'host', 'term'] as const
export type MaskKind = (typeof MASK_KINDS)[number]

export const MASK_KIND_LABEL: Record<MaskKind, string> = {
  secret: 'Keys and tokens',
  email: 'Email addresses',
  phone: 'Phone numbers',
  ip: 'IP addresses',
  host: 'Internal host names',
  term: 'Custom terms',
}

/** one entry per line (or comma separated); trimmed, blanks and duplicates dropped, order kept */
export function parseList(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/[\n,]/)) {
    const v = raw.trim()
    if (v && !out.includes(v)) out.push(v)
  }
  return out
}

export const listText = (xs: readonly string[]): string => xs.join('\n')

/** a field the administrator fixed: the field itself or one of its parents is in `locked` */
export function isLocked(locked: readonly string[], field: string): boolean {
  return locked.some((l) => l === field || field.startsWith(`${l}.`))
}

/** an allowlist entry that is plainly not a host, host:port, *.domain, IP or CIDR (shown as a warning, still saved) */
export function badAllowEntry(entry: string): boolean {
  return !/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i.test(entry) && !/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?(:\d{1,5})?$/.test(entry) && !/^\[?[0-9a-f:]+\]?(\/\d{1,3})?$/i.test(entry)
}

export type Tone = 'ok' | 'warn' | 'off'

/** the one-line state at the top of the page */
export function egressSummary(r: EnterpriseResponse): { tone: Tone; text: string } {
  const p = r.policy
  if (!p.enabled) return { tone: 'off', text: 'Intranet mode is off. The agent can reach any address the model or a tool asks for.' }
  if (p.egress.mode === 'open') return { tone: 'warn', text: 'Intranet mode is on, but outbound connections are not limited (egress mode: open).' }
  const n = p.egress.allow.length
  return {
    tone: 'ok',
    text: n
      ? `Outbound connections are limited to ${n} allowlisted ${n === 1 ? 'entry' : 'entries'}${p.egress.allowPrivateNetworks ? ', private networks' : ''}${p.egress.allowModelHosts ? ' and configured model hosts' : ''}.`
      : `Outbound connections are limited to ${[p.egress.allowPrivateNetworks && 'private networks', p.egress.allowModelHosts && 'configured model hosts'].filter(Boolean).join(' and ') || 'this computer only'}.`,
  }
}

export function storageSummary(s: EnterpriseResponse['storage']): { tone: Tone; text: string } {
  if (s.state === 'on') return { tone: 'ok', text: s.wrapped ? 'Chat content, memory and audit lines are encrypted on disk; the data key is protected by the system keychain.' : 'Chat content, memory and audit lines are encrypted on disk.' }
  if (s.state === 'unavailable') return { tone: 'warn', text: `Encryption on disk is on in the policy but not active: ${s.reason}` }
  return { tone: 'off', text: 'Encryption on disk is off. Chats and memory are stored as plain files in your data folder.' }
}

/** total placeholders made since start */
export const maskedTotal = (r: EnterpriseResponse): number => Object.values(r.redacted ?? {}).reduce((a, b) => a + (b ?? 0), 0)

/** a PUT body holding only what the user can change (locked fields are left out, the server would refuse them) */
export function editableBody(locked: readonly string[], b: EnterprisePutBody): EnterprisePutBody {
  const out: EnterprisePutBody = {}
  if (b.enabled !== undefined && !isLocked(locked, 'enabled')) out.enabled = b.enabled
  for (const group of ['egress', 'redaction', 'storage'] as const) {
    const src = b[group] as Record<string, unknown> | undefined
    if (!src) continue
    const kept = Object.fromEntries(Object.entries(src).filter(([k]) => !isLocked(locked, `${group}.${k}`)))
    if (Object.keys(kept).length) (out as Record<string, unknown>)[group] = kept
  }
  return out
}
