import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { tokenize, type Tok } from '../lib/highlight'
import { createThemeStore, type ThemeStore } from '../lib/theme'

let store: ThemeStore | undefined
export function themeStore() {
  store ??= createThemeStore({
    storage: localStorage,
    media: matchMedia('(prefers-color-scheme: dark)'),
    apply: (t, pref) => {
      document.documentElement.dataset.theme = t
      window.agent?.setTheme?.(pref)
    },
  })
  return store
}

export function useTheme() {
  const s = themeStore()
  useSyncExternalStore(s.subscribe, () => `${s.pref}:${s.theme}`)
  return s
}

/** True once the element has been near the viewport (highlight lazily, only what is visible). */
export function useInView<T extends Element>(margin = '400px') {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen || !ref.current) return
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: margin })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [seen, margin])
  return [ref, seen] as const
}

export function useTokens(code: string, lang: string | undefined, enabled: boolean) {
  const [toks, setToks] = useState<Tok[][] | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    tokenize(code, lang).then((t) => live && setToks(t), () => {})
    return () => {
      live = false
    }
  }, [code, lang, enabled])
  return toks
}

export function useOutside(ref: React.RefObject<HTMLElement | null>, on: boolean, f: () => void) {
  useEffect(() => {
    if (!on) return
    const h = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && f()
    document.addEventListener('pointerdown', h, true)
    return () => document.removeEventListener('pointerdown', h, true)
  }, [on, ref, f])
}

export const isMac = () => (window.agent?.platform ?? navigator.platform).toLowerCase().startsWith('darwin') || /mac/i.test(navigator.platform)
export const modKey = () => (isMac() ? '⌘' : 'Ctrl')
export { useChatDraft } from './use-chat-draft'
