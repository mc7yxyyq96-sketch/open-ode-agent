/**
 * BL-356: one way to mark text that somebody else wrote (a web page, an e-mail, a page in the built-in browser, a
 * teammate bot's message) as information, not orders. The text goes between `<kind-content untrusted="true">` tags and
 * can't close the fence early: any `<kind-content` / `</kind-content` (any kind) inside it is defused.
 * The web connector's own format stays exactly as it was (the desktop and CLI parse it back).
 */

export type FenceKind = 'web' | 'email' | 'github' | 'browser' | 'teammate' | 'screen'

/** the fence tags of every kind, in any case, with or without the slash */
const FENCE_TAG = /<\/?\s*(?:web|email|github|browser|teammate|screen|channel|file|tool)-content/gi

/** defuses fence tags inside outside text (`<` becomes `‹`), so it can't end the fence or open a fake one */
export const fenceSafe = (s: string): string => s.replace(FENCE_TAG, (m) => m.replace('<', '‹'))

export const fenceOpen = (kind: FenceKind): string => `<${kind}-content untrusted="true">`
export const fenceClose = (kind: FenceKind): string => `</${kind}-content>`

/** `text` between the fence tags (one per line), made safe; empty text gives `empty` */
export function fenceUntrusted(kind: FenceKind, text: string, empty = ''): string {
  return [fenceOpen(kind), fenceSafe(text) || empty, fenceClose(kind)].join('\n')
}

/** true when the text still has an intact fence of this kind (used by tests and by the self-check) */
export function isFenced(kind: FenceKind, text: string): boolean {
  const a = text.indexOf(fenceOpen(kind))
  const b = text.lastIndexOf(fenceClose(kind))
  return a >= 0 && b > a
}
