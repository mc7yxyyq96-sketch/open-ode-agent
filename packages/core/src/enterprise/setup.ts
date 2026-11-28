/**
 * One call for hosts (CLI, desktop main process): apply the enterprise policy to this process.
 */
import { DataKeyUnavailableError, FieldCipher, type KeyWrapper, loadOrCreateDataKey, setDataCipher, type DataKeyStatus } from './at-rest'
import { type EnterprisePolicy, loadEnterprisePolicy } from './config'
import { hostsOfUrls, installEgressGuard, uninstallEgressGuard } from './egress'
import { isLocalEndpoint, Redactor, withRedaction } from './redaction'
import type { SandboxSettings } from '../sandbox'

export interface EnterpriseRuntime {
  policy: EnterprisePolicy
  /** set when outbound redaction is on */
  redactor?: Redactor
  /** at-rest encryption state: `off` (policy), a key source, or `unavailable` with the reason */
  storage: { state: 'off' } | ({ state: 'on' } & DataKeyStatus) | { state: 'unavailable'; reason: string }
  /** wrap a model so its traffic is redacted (no-op when redaction is off, or skipped for local endpoints by policy) */
  wrapModel<M>(model: M, baseURL?: string): M
  /** tell the egress guard which model endpoints are configured now (for `allowModelHosts`) */
  setModelUrls(urls: (string | undefined)[]): void
  /** stricter session defaults in enterprise mode: the outbound approval gate on, sandbox without network */
  sessionDefaults(): { outboundGate: boolean; sandboxNetwork: boolean | undefined }
}

export interface ApplyPolicyOptions {
  policy?: EnterprisePolicy
  /** where data.key lives (the CLI: ~/.ode; the desktop: its userData folder) */
  dataDir: string
  /** OS keychain wrapper for the data key (desktop: Electron safeStorage) */
  keyWrapper?: KeyWrapper
  modelUrls?: (string | undefined)[]
  env?: NodeJS.ProcessEnv
}

export function applyEnterprisePolicy(o: ApplyPolicyOptions): EnterpriseRuntime {
  const policy = o.policy ?? loadEnterprisePolicy({ env: o.env })
  let modelUrls = o.modelUrls ?? []
  const installEgress = () => {
    if (policy.egress.mode === 'allowlist') installEgressGuard(policy.egress, hostsOfUrls(modelUrls))
    else uninstallEgressGuard()
  }
  installEgress()

  let storage: EnterpriseRuntime['storage'] = { state: 'off' }
  if (policy.storage.encrypt) {
    try {
      const { key, status } = loadOrCreateDataKey({ dir: o.dataDir, wrapper: o.keyWrapper, env: o.env })
      setDataCipher(new FieldCipher(key))
      storage = { state: 'on', ...status }
    } catch (e) {
      setDataCipher(undefined)
      storage = { state: 'unavailable', reason: e instanceof DataKeyUnavailableError || e instanceof Error ? e.message : String(e) }
    }
  } else setDataCipher(undefined)

  const redactor = policy.redaction.enabled
    ? new Redactor({ kinds: policy.redaction.kinds, internalDomains: policy.redaction.internalDomains, terms: policy.redaction.terms })
    : undefined

  return {
    policy,
    redactor,
    storage,
    wrapModel(model, baseURL) {
      if (!redactor) return model
      if (policy.redaction.skipForLocalModels && isLocalEndpoint(baseURL)) return model
      return withRedaction(model, redactor)
    },
    setModelUrls(urls) {
      modelUrls = urls
      installEgress()
    },
    sessionDefaults() {
      return policy.enabled ? { outboundGate: true, sandboxNetwork: false } : { outboundGate: false, sandboxNetwork: undefined }
    },
  }
}

/**
 * Enterprise default for the Bash sandbox: workspace-write without network, unless the user's own settings chose
 * otherwise (a project file can only make it stricter, see settings).
 */
export function enterpriseSandboxSettings(s: SandboxSettings | undefined, policy: Pick<EnterprisePolicy, 'enabled'>): SandboxSettings | undefined {
  if (!policy.enabled) return s
  return { ...s, mode: s?.mode ?? 'workspace-write', network: s?.network ?? false }
}
