// Enterprise / intranet mode: GET /api/enterprise and PUT /api/enterprise (the settings page's 安全 section).
import type { EgressMode, RedactionKind } from '@ode/core'

export interface EnterprisePolicyView {
  enabled: boolean
  egress: { mode: EgressMode; allow: string[]; allowPrivateNetworks: boolean; allowModelHosts: boolean }
  redaction: { enabled: boolean; kinds: RedactionKind[]; internalDomains: string[]; terms: string[]; skipForLocalModels: boolean }
  storage: { encrypt: boolean }
}

export interface EnterpriseBlockedView {
  host: string
  port?: number
  at: string
}

export interface EnterpriseResponse {
  policy: EnterprisePolicyView
  /** dotted field names fixed by the administrator's managed policy file (read only on the page) */
  locked: string[]
  /** policy files that were read, user file first */
  sources: string[]
  /** where PUT saves the user's part */
  userFile: string
  /** whether this process applied the policy (false: the host started without it, changes apply after a restart) */
  applied: boolean
  /** at-rest encryption of the local stores in this process */
  storage: { state: 'off' } | { state: 'on'; source: string; wrapped?: boolean } | { state: 'unavailable'; reason: string }
  /** outbound redaction counters since start (placeholders made per kind) */
  redacted?: Partial<Record<RedactionKind, number>>
  /** the last outbound connections the allowlist refused (newest first, at most 50) */
  blocked: EnterpriseBlockedView[]
  /** a change that only takes effect after the app restarts (at-rest encryption on / off) */
  restartNeeded?: boolean
}

export type EnterprisePutBody = Partial<{
  enabled: boolean
  egress: Partial<EnterprisePolicyView['egress']>
  redaction: Partial<EnterprisePolicyView['redaction']>
  storage: Partial<EnterprisePolicyView['storage']>
}>
