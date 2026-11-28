import type { ProviderId } from '@ode/core'
import type { ProviderInfo } from './protocol'

/** Defaults include saved connections, not only built-ins. Scripted runs must never fall through to paid keys. */
export function defaultProviderOf(providers: readonly Pick<ProviderInfo, 'id' | 'available' | 'connection'>[], scripted: boolean, explicit?: ProviderId): ProviderId | undefined {
  const preferred: ProviderId[] = scripted ? ['mock', 'deepseek', 'anthropic', 'openai'] : ['deepseek', 'anthropic', 'openai', 'mock']
  const available = (id: ProviderId) => providers.some((p) => p.id === id && p.available)
  if (!scripted) preferred.unshift(...providers.filter((p) => p.connection && p.available).map((p) => p.id))
  // an explicit default (AppOptions.defaultProvider) remains authoritative
  if (explicit) preferred.unshift(explicit)
  return preferred.find(available)
}
