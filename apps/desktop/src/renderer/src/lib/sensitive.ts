import { t } from '../i18n'

/**
 * BL-098: a browser action on a real site that pays, sends, signs in, changes an account or deletes something.
 * The agent asks every time (even in Auto) and the prompt has no "Always allow".
 */
export type SensitiveInfo = { category: string; reason: string; site?: string }
type Like = { permission?: { sensitive?: SensitiveInfo } }

export const sensitiveOf = (x: Like): SensitiveInfo | undefined => x.permission?.sensitive

const TITLES: Record<string, string> = {
  payment: 'Pay on this site?',
  send: 'Send or publish this?',
  login: 'Sign in on this site?',
  account: 'Change your account?',
  delete: 'Delete this?',
}

/** the approval's title for a category */
export function sensitiveTitle(category: string): string {
  return t(TITLES[category] ?? 'Allow this sensitive action?')
}

const VERBS: Array<[RegExp, string]> = [
  [/^clicks (.+)$/, 'clicks {what}'],
  [/^types card details into (.+)$/, 'types card details into {what}'],
  [/^types a password into (.+)$/, 'types a password into {what}'],
  [/^submits a form with (.+)$/, 'submits a form with {what}'],
  [/^submits the form from (.+)$/, 'submits the form from {what}'],
  [/^fills card details \((.+)\)$/, 'fills card details ({what})'],
  [/^fills a password \((.+)\)$/, 'fills a password ({what})'],
  [/^submits (.+)$/, 'submits {what}'],
]

/** the core's one-line reason ('clicks button "Pay" on shop.example'), in the UI language */
export function sensitiveReason(s: SensitiveInfo): string {
  let r = s.reason.trim()
  let site = ''
  if (s.site && r.endsWith(` on ${s.site}`)) {
    r = r.slice(0, -` on ${s.site}`.length)
    site = s.site
  }
  let out = r
  for (const [re, key] of VERBS) {
    const m = re.exec(r)
    if (m) {
      out = t(key, { what: m[1]! })
      break
    }
  }
  return site ? t('{action} on {site}', { action: out, site }) : out
}

/**
 * BL-098 slice 2: "Don't ask again for {kind} on {site}". Payments can never be trusted per site, and an action
 * with no known site (e.g. some MCP browser tools) can't be either.
 */
export const canTrustSite = (s: SensitiveInfo | undefined): s is SensitiveInfo & { site: string } => !!s && !!s.site && s.category !== 'payment' && s.category in TITLES

const KINDS: Record<string, string> = {
  send: 'posting or sending',
  login: 'signing in',
  account: 'account changes',
  delete: 'deleting',
}

/** what a trusted-site entry allows, as a short phrase ("posting or sending") */
export function sensitiveKind(category: string): string {
  return t(KINDS[category] ?? category)
}

/** sorted rows for the trusted-sites list */
export function trustedSiteRows(sites: Record<string, string[]>): Array<{ site: string; categories: string[] }> {
  return Object.entries(sites)
    .filter(([, c]) => c.length)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([site, categories]) => ({ site, categories }))
}
