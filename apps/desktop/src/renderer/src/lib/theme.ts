export type ThemePref = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'
export const THEME_KEY = 'agent.theme'
const PREFS: ThemePref[] = ['system', 'dark', 'light']

export const resolveTheme = (pref: ThemePref, systemDark: boolean): Theme => (pref === 'system' ? (systemDark ? 'dark' : 'light') : pref)
export const nextPref = (p: ThemePref): ThemePref => PREFS[(PREFS.indexOf(p) + 1) % PREFS.length]!

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>
type Media = { matches: boolean; addEventListener(t: 'change', f: (e: { matches: boolean }) => void): void; removeEventListener(t: 'change', f: (e: { matches: boolean }) => void): void }

export function loadPref(storage: Storage): ThemePref {
  const v = storage.getItem(THEME_KEY)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

/**
 * Theme preference store: persists the preference, follows the OS while set to "system" and
 * notifies subscribers with the resolved theme. `apply` writes it to the document.
 */
export function createThemeStore(o: { storage: Storage; media: Media; apply?: (t: Theme, pref: ThemePref) => void }) {
  let pref = loadPref(o.storage)
  let systemDark = o.media.matches
  const subs = new Set<() => void>()
  const emit = () => {
    o.apply?.(resolveTheme(pref, systemDark), pref)
    subs.forEach((f) => f())
  }
  const onMedia = (e: { matches: boolean }) => {
    systemDark = e.matches
    if (pref === 'system') emit()
  }
  o.media.addEventListener('change', onMedia)
  o.apply?.(resolveTheme(pref, systemDark), pref)
  return {
    get pref() {
      return pref
    },
    get theme() {
      return resolveTheme(pref, systemDark)
    },
    set(p: ThemePref) {
      pref = p
      o.storage.setItem(THEME_KEY, p)
      emit()
    },
    cycle() {
      this.set(nextPref(pref))
    },
    subscribe(f: () => void) {
      subs.add(f)
      return () => subs.delete(f)
    },
    dispose() {
      o.media.removeEventListener('change', onMedia)
      subs.clear()
    },
  }
}
export type ThemeStore = ReturnType<typeof createThemeStore>
