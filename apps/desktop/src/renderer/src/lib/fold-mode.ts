import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

export const FOLD_KEY = 'agent.fold'
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
let enabled = typeof window !== 'undefined' && window.localStorage?.getItem(FOLD_KEY) !== 'off'

export function setFold(next: boolean) {
  localStorage.setItem(FOLD_KEY, next ? 'on' : 'off')
  enabled = next
  for (const fn of listeners) fn()
}

export function useFold() {
  return useSyncExternalStore(subscribe, () => enabled, () => false)
}

/** Native compact mode reuses this renderer. Keep subscriptions and drafts alive while hidden. */
export function useFoldWindow(fold: boolean, blocked: boolean, onError: (message: string) => void) {
  const [mini, setMini] = useState(false)
  const bridge = window.agent?.fold
  useLayoutEffect(() => {
    document.documentElement.dataset.fold = fold ? 'on' : 'off'
    return () => { delete document.documentElement.dataset.fold }
  }, [fold])
  useEffect(() => bridge?.onChange(setMini), [bridge])
  const change = useCallback(async (next: boolean) => {
    try {
      const actual = await bridge?.setCompact(next)
      setMini(!!actual)
      return actual === next
    } catch (error) {
      onError(String(error))
      return false
    }
  }, [bridge, onError])
  useEffect(() => {
    if (!mini) return
    if (!fold || blocked) void change(false)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void change(false)
      }
      // Let focused controls receive Enter/Space, but never trigger hidden chat shortcuts.
      if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [fold, mini, blocked, change])
  return { mini, change, available: !!bridge && !blocked }
}
