// BL-107a: UI language (zh-CN + en). gettext-style: the English text is the key, so untranslated strings
// fall back to English and never show a raw id. The language follows the system (navigator.languages,
// which Electron takes from the OS) until the user picks one; the choice is saved on this device.
// Pure module (no React import) so lib/ helpers can translate too; `useLocale()` lives in ./react.
import { ZH_CN } from './zh-CN'

export type Locale = 'en' | 'zh-CN'
export type LangPref = 'system' | Locale
export const LANG_KEY = 'agent.lang'
export const LOCALES: Locale[] = ['en', 'zh-CN']
/** Each language's name in itself (menus show these regardless of the current language). */
export const LOCALE_NAME: Record<Locale, string> = { en: 'English', 'zh-CN': '简体中文' }

type Vars = Record<string, string | number>
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

const DICTS: Record<Locale, Record<string, string> | null> = { en: null, 'zh-CN': ZH_CN }

/** Map a BCP-47 tag to a supported locale: any Chinese → zh-CN (one Chinese catalogue for now), else English. */
export function matchLocale(tag: string | undefined | null): Locale | undefined {
  if (!tag) return undefined
  const t = tag.toLowerCase().replace('_', '-')
  if (t === 'zh' || t.startsWith('zh-')) return 'zh-CN'
  if (t === 'en' || t.startsWith('en-')) return 'en'
  return undefined
}

/** The first system language we support wins; English if none. */
export function systemLocale(langs: readonly string[] | undefined): Locale {
  for (const l of langs ?? []) {
    const m = matchLocale(l)
    if (m) return m
  }
  return 'en'
}

export const resolveLocale = (pref: LangPref, langs: readonly string[] | undefined): Locale => (pref === 'system' ? systemLocale(langs) : pref)

export function loadLangPref(storage: Storage | undefined): LangPref {
  const v = storage?.getItem(LANG_KEY)
  return v === 'en' || v === 'zh-CN' || v === 'system' ? v : 'system'
}

/** Replace `{name}` placeholders; unknown names are left as is. */
export function format(s: string, vars?: Vars): string {
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

/** Placeholder names in a message, sorted (used by the catalogue test). */
export const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

/** Translate an English message into `locale` (English or a missing entry → the English text). */
export function translate(locale: Locale, en: string, vars?: Vars): string {
  return format(DICTS[locale]?.[en] || en, vars)
}

// ---- the app-wide store -------------------------------------------------------------------------------
const nav = () => (typeof navigator === 'undefined' ? undefined : navigator.languages?.length ? navigator.languages : [navigator.language])
const store = () => (typeof localStorage === 'undefined' ? undefined : localStorage)
let pref: LangPref = 'system'
let locale: Locale = 'en'
let started = false
const subs = new Set<() => void>()

function apply() {
  locale = resolveLocale(pref, nav())
  if (typeof document !== 'undefined') document.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en'
}
function start() {
  if (started) return
  started = true
  pref = loadLangPref(store())
  apply()
  if (typeof window !== 'undefined')
    window.addEventListener('languagechange', () => {
      if (pref !== 'system') return
      apply()
      subs.forEach((f) => f())
    })
}

export function getLocale(): Locale {
  start()
  return locale
}
export function getLangPref(): LangPref {
  start()
  return pref
}
export function setLangPref(p: LangPref) {
  start()
  pref = p
  store()?.setItem(LANG_KEY, p)
  apply()
  subs.forEach((f) => f())
}
export function subscribeLocale(f: () => void) {
  start()
  subs.add(f)
  return () => void subs.delete(f)
}
/** Test hook: reset the store to a given system language list and preference. */
export function _resetLocale(o: { pref?: LangPref; langs?: string[] } = {}) {
  started = true
  pref = o.pref ?? 'system'
  locale = resolveLocale(pref, o.langs ?? ['en-US'])
}

/** Translate in the current UI language. */
export const t = (en: string, vars?: Vars) => translate(getLocale(), en, vars)
/** Plural: `one` when n === 1, else `other`; `{n}` is filled in. Chinese has one form (the `other` entry). */
export const tn = (n: number, one: string, other: string, vars?: Vars) => (getLocale() === 'zh-CN' ? t(other, { n, ...vars }) : t(n === 1 ? one : other, { n, ...vars }))
/** A label table whose values read translated (keys and iteration stay the same). */
export function tmap<T extends Record<string, string>>(m: T): T {
  return new Proxy(m, { get: (o, k) => (typeof k === 'string' && Object.hasOwn(o, k) ? t(o[k] as string) : Reflect.get(o, k)) })
}
