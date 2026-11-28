import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react'
import { getLangPref, getLocale, setLangPref, subscribeLocale, systemLocale, translate, type LangPref, type Locale } from './index'

/** Re-render when the UI language changes. App calls it, so the whole (un-memoised) tree follows. */
export function useLocale(): { locale: Locale; pref: LangPref; system: Locale; set(p: LangPref): void } {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale)
  const pref = useSyncExternalStore(subscribeLocale, getLangPref, getLangPref)
  return { locale, pref, system: systemLocale(typeof navigator === 'undefined' ? undefined : navigator.languages), set: setLangPref }
}

/**
 * BL-107b: translate a sentence with React nodes in it (a `<code>` path, a bold count): the whole sentence is one
 * catalogue entry, so word order can change per language. `{name}` placeholders take strings, numbers or nodes.
 */
export function tj(en: string, vars: Record<string, ReactNode>): ReactNode {
  const s = translate(getLocale(), en)
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    if (!(m[1]! in vars)) continue
    if (m.index! > last) out.push(s.slice(last, m.index))
    out.push(createElement(Fragment, { key: i++ }, vars[m[1]!]))
    last = m.index! + m[0].length
  }
  out.push(s.slice(last))
  return createElement(Fragment, null, ...out)
}
