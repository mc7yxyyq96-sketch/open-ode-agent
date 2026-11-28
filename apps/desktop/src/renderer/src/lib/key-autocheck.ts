/**
 * t180u: check an API key while it is typed. 800 ms after the last keystroke the candidate key goes to the local
 * server (`probe-key`, nothing stored), which lists the models; a good key is then saved to the OS keychain and the
 * model list refreshed. A rejected key says so; a network problem keeps the last good list. The key is never logged
 * or shown back.
 */
import { useEffect, useRef, useState } from 'react'
import type { ProbeKeyResponse } from '@ode/server'

export const KEY_CHECK_DEBOUNCE_MS = 800

export type KeyCheck =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'ok'; chat: number }
  | { phase: 'invalid' }
  | { phase: 'network' }

/** what one probe answer means for the UI (pure; tested) */
export function keyCheckOf(r: ProbeKeyResponse): KeyCheck {
  if (r.ok) return { phase: 'ok', chat: r.models.length }
  return r.kind === 'auth' ? { phase: 'invalid' } : { phase: 'network' }
}

/** the line under the key field (English keys; the caller translates) */
export function keyCheckLine(k: KeyCheck): { text: string; vars?: Record<string, number>; tone: 'muted' | 'ok' | 'bad' | 'warn' } | null {
  switch (k.phase) {
    case 'checking':
      return { text: 'Checking the key…', tone: 'muted' }
    case 'ok':
      return { text: 'Key accepted · {n} models', vars: { n: k.chat }, tone: 'ok' }
    case 'invalid':
      return { text: 'The key was rejected. Check it and try again.', tone: 'bad' }
    case 'network':
      return { text: 'Could not reach the service; the model list was kept.', tone: 'warn' }
    default:
      return null
  }
}

/**
 * Debounced probe of `key`; `onGood(key)` runs once per accepted key (save + refresh). Typing again cancels a
 * pending or in-flight check (its answer is dropped).
 */
export function useKeyAutoCheck(key: string, probe: (key: string) => Promise<ProbeKeyResponse>, onGood: (key: string) => Promise<void> | void, o: { enabled: boolean; delay?: number; valid?: (k: string) => boolean } = { enabled: true }): KeyCheck {
  const [state, setState] = useState<KeyCheck>({ phase: 'idle' })
  const seq = useRef(0)
  const cb = useRef({ probe, onGood, valid: o.valid })
  cb.current = { probe, onGood, valid: o.valid }
  useEffect(() => {
    const n = ++seq.current
    const k = key.trim()
    if (!o.enabled || !k || (cb.current.valid && !cb.current.valid(k))) {
      setState((s) => (s.phase === 'idle' ? s : { phase: 'idle' }))
      return
    }
    const timer = setTimeout(async () => {
      if (n !== seq.current) return
      setState({ phase: 'checking' })
      let next: KeyCheck
      try {
        next = keyCheckOf(await cb.current.probe(k))
      } catch {
        next = { phase: 'network' }
      }
      if (n !== seq.current) return
      setState(next)
      if (next.phase === 'ok') await cb.current.onGood(k)
    }, o.delay ?? KEY_CHECK_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [key, o.enabled, o.delay])
  return state
}
