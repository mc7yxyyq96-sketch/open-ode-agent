// `ode policy`: the effective enterprise policy as plain text. Pure (unit-tested). Lists counts and the user's own
// entries; it never prints keys.
import type { EnterprisePolicy } from '@ode/core'

export function policyText(p: EnterprisePolicy, o: { managedFile: string; userFile: string }): string {
  const lock = (f: string) => (p.locked.some((l) => l === f || f.startsWith(`${l}.`)) ? ' (managed)' : '')
  const yes = (b: boolean) => (b ? 'on' : 'off')
  const lines = [
    `Intranet mode: ${yes(p.enabled)}${lock('enabled')}`,
    `Outbound: ${p.egress.mode === 'allowlist' ? 'allowlist only' : 'open'}${lock('egress.mode')}`,
    `  allowlist (${p.egress.allow.length}): ${p.egress.allow.length ? p.egress.allow.join(', ') : '—'}${lock('egress.allow')}`,
    `  private networks: ${yes(p.egress.allowPrivateNetworks)}${lock('egress.allowPrivateNetworks')}`,
    `  configured model hosts: ${yes(p.egress.allowModelHosts)}${lock('egress.allowModelHosts')}`,
    `Masking: ${yes(p.redaction.enabled)}${lock('redaction.enabled')}`,
    `  kinds: ${p.redaction.kinds.join(', ') || '—'}`,
    `  internal domains: ${p.redaction.internalDomains.length}, custom terms: ${p.redaction.terms.length}`,
    `  skip for local / intranet models: ${yes(p.redaction.skipForLocalModels)}`,
    `Local encryption: ${yes(p.storage.encrypt)}${lock('storage.encrypt')}`,
    `Files read: ${p.sources.length ? p.sources.join(', ') : 'none (defaults)'}`,
    `User file: ${o.userFile}`,
    `Managed file: ${o.managedFile}`,
  ]
  return `${lines.join('\n')}\n`
}
