import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron'

/**
 * Native title bar integration (BL-016), kept pure so it can be unit-tested.
 * - mac: hidden inset title bar; traffic lights sit inside our 52px header, the header is the drag region
 * - windows: hidden title bar + overlay caption buttons tinted to the theme, header is the drag region
 * - linux: the default system frame (window managers differ too much to draw our own)
 */
export type ChromeKind = 'mac' | 'windows' | 'linux'

/** Must match --header-h in tokens.css. */
export const HEADER_H = 52

/** Window background before the renderer paints (matches --bg in tokens.css). */
export const BG = { dark: '#0d0e11', light: '#ffffff' } as const
/** Caption button glyphs on Windows (match --text-2). */
const SYMBOL = { dark: '#a9adb8', light: '#50555f' } as const

export function chromeKind(platform: string, override?: string): ChromeKind {
  if (override === 'mac' || override === 'windows' || override === 'linux') return override
  return platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : 'linux'
}

export function titleBarOverlay(dark: boolean): TitleBarOverlayOptions {
  return { color: dark ? BG.dark : BG.light, symbolColor: dark ? SYMBOL.dark : SYMBOL.light, height: HEADER_H - 1 }
}

export function windowChrome(kind: ChromeKind, dark: boolean): Partial<BrowserWindowConstructorOptions> {
  if (kind === 'mac') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: Math.round((HEADER_H - 16) / 2) } }
  if (kind === 'windows') return { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay(dark) }
  return {}
}

/** Renderer flag passed through `additionalArguments` and read by the preload. */
export const chromeArg = (kind: ChromeKind) => `--agent-chrome=${kind}`
export function parseChromeArg(argv: readonly string[]): ChromeKind | undefined {
  const v = argv.find((a) => a.startsWith('--agent-chrome='))?.slice('--agent-chrome='.length)
  return v === 'mac' || v === 'windows' || v === 'linux' ? v : undefined
}
