import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface WindowRect {
  x?: number
  y?: number
  width: number
  height: number
}

export interface SavedWindowState extends WindowRect {
  maximized?: boolean
}

export interface DisplayWorkArea {
  workArea: { x: number; y: number; width: number; height: number }
}

export interface WindowStateFs {
  readFileSync(path: string, encoding: 'utf8'): string
  mkdirSync(path: string, opts: { recursive: true }): void
  writeFileSync(path: string, data: string, opts: { mode: number }): void
  renameSync(from: string, to: string): void
}

export interface TrackableWindow {
  isDestroyed(): boolean
  isMaximized(): boolean
  isMinimized(): boolean
  isFullScreen(): boolean
  getBounds(): { x: number; y: number; width: number; height: number }
  maximize(): void
  on(event: 'resize' | 'move' | 'close' | 'maximize' | 'unmaximize', listener: () => void): unknown
}

export const WINDOW_STATE_FILE = 'window-state.json'
export const DEFAULT_WINDOW_WIDTH = 1280
export const DEFAULT_WINDOW_HEIGHT = 820
export const MIN_WINDOW_WIDTH = 900
export const MIN_WINDOW_HEIGHT = 560

const MIN_VISIBLE_X = 120
const MIN_VISIBLE_Y = 80

const defaultFs: WindowStateFs = {
  readFileSync: (p, enc) => readFileSync(p, enc),
  mkdirSync: (p, o) => mkdirSync(p, o),
  writeFileSync: (p, d, o) => writeFileSync(p, d, o),
  renameSync: (a, b) => renameSync(a, b),
}

const isFiniteInt = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export function parseWindowState(raw: unknown): SavedWindowState | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  if (!isFiniteInt(o.width) || !isFiniteInt(o.height)) return undefined
  const width = Math.max(MIN_WINDOW_WIDTH, Math.round(o.width))
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.round(o.height))
  const hasPos = isFiniteInt(o.x) && isFiniteInt(o.y)
  return {
    width,
    height,
    ...(hasPos ? { x: Math.round(o.x as number), y: Math.round(o.y as number) } : {}),
    ...(o.maximized === true ? { maximized: true } : {}),
  }
}

function visibleOnDisplay(rect: Required<WindowRect>, area: DisplayWorkArea['workArea']): boolean {
  const overlapW = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x)
  const overlapH = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y)
  return overlapW >= MIN_VISIBLE_X && overlapH >= MIN_VISIBLE_Y
}

/**
 * Clamp saved window size/position against connected displays so unplugging an external monitor
 * never opens the window off-screen.
 */
export function clampWindowBounds(saved: SavedWindowState | undefined, displays: readonly DisplayWorkArea[]): SavedWindowState {
  if (!saved) return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT }
  if (!displays.length) return saved
  const primary = displays[0]!.workArea
  const maxW = Math.max(MIN_WINDOW_WIDTH, primary.width)
  const maxH = Math.max(MIN_WINDOW_HEIGHT, primary.height)
  const width = Math.min(Math.max(MIN_WINDOW_WIDTH, saved.width), maxW)
  const height = Math.min(Math.max(MIN_WINDOW_HEIGHT, saved.height), maxH)

  if (saved.x === undefined || saved.y === undefined) {
    return { width, height, ...(saved.maximized ? { maximized: true } : {}) }
  }
  const candidate = { x: saved.x, y: saved.y, width, height }
  const match = displays.find((d) => visibleOnDisplay(candidate, d.workArea))
  if (!match) {
    return { width, height, ...(saved.maximized ? { maximized: true } : {}) }
  }
  const fitW = Math.min(width, Math.max(MIN_WINDOW_WIDTH, match.workArea.width))
  const fitH = Math.min(height, Math.max(MIN_WINDOW_HEIGHT, match.workArea.height))
  const y = Math.max(match.workArea.y, saved.y)
  return { x: saved.x, y, width: fitW, height: fitH, ...(saved.maximized ? { maximized: true } : {}) }
}

export function loadWindowState(file: string, displays: readonly DisplayWorkArea[], fsImpl: WindowStateFs = defaultFs): SavedWindowState {
  try {
    const parsed = parseWindowState(JSON.parse(fsImpl.readFileSync(file, 'utf8')))
    return clampWindowBounds(parsed, displays)
  } catch {
    return clampWindowBounds(undefined, displays)
  }
}

export function saveWindowState(file: string, state: SavedWindowState, fsImpl: WindowStateFs = defaultFs): void {
  try {
    fsImpl.mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fsImpl.writeFileSync(tmp, JSON.stringify(state) + '\n', { mode: 0o600 })
    fsImpl.renameSync(tmp, file)
  } catch {}
}

export function bindWindowState(
  win: TrackableWindow,
  file: string,
  initial: SavedWindowState,
  opts: { fs?: WindowStateFs; debounceMs?: number; normalState?: () => SavedWindowState | undefined } = {},
): { flush(): void } {
  const fsImpl = opts.fs ?? defaultFs
  const debounceMs = opts.debounceMs ?? 300
  let current: SavedWindowState = { ...initial }
  let timer: ReturnType<typeof setTimeout> | undefined

  if (initial.maximized) win.maximize()

  const capture = () => {
    if (win.isDestroyed()) return
    const normal = opts.normalState?.()
    if (normal) {
      current = normal
      return
    }
    const maximized = win.isMaximized()
    if (!maximized && !win.isMinimized() && !win.isFullScreen()) {
      const b = win.getBounds()
      current = { x: b.x, y: b.y, width: Math.max(MIN_WINDOW_WIDTH, b.width), height: Math.max(MIN_WINDOW_HEIGHT, b.height) }
    } else {
      current = { ...current, ...(maximized ? { maximized: true } : { maximized: undefined }) }
    }
  }

  const flush = () => {
    if (timer) (clearTimeout(timer), (timer = undefined))
    capture()
    saveWindowState(file, current, fsImpl)
  }

  const schedule = () => {
    capture()
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      saveWindowState(file, current, fsImpl)
    }, debounceMs)
  }

  for (const ev of ['resize', 'move', 'maximize', 'unmaximize'] as const) win.on(ev, schedule)
  win.on('close', flush)
  return { flush }
}
