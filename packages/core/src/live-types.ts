/** Network-free preview in a separate, short-lived browser. Coordinates are CSS pixels. */
export type LiveViewport = { width: number; height: number }
export type LiveTarget = {
  selector: string; tag: string; label: string; x: number; y: number; width: number; height: number
}
export type LiveAction =
  | { kind: 'pick'; x: number; y: number }
  | { kind: 'click'; x: number; y: number; expectedSelector?: string }
  | { kind: 'scroll'; x: number; y: number; deltaY: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: 'Enter' | 'Backspace' | 'Tab' | 'Escape' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' }
  | { kind: 'locate'; selector: string }
export type LiveFrame = LiveViewport & {
  jpeg: string // raw base64
  target?: LiveTarget // pick/locate or pre-click hit; undefined on miss
  title?: string
  errors?: number
}
export type LiveAsset = { bytes: Buffer; mime: string }
/** Classic Node pair or detected framework project. Empty entry means that side is absent. */
export type LiveStack = {
  frontend: string; backend: string; files?: string[]
  framework?: 'vite' | 'next' | 'fastapi'; app?: string
}
export type LiveFramework = { entry: string; stack: LiveStack }
export type LiveProject = {
  entry: string; digest: string; assets: Map<string, LiveAsset> // decoded workspace-relative POSIX paths
  /** Host-only dependency root, never accepted from the client or a model. */
  frameworkRoot?: string
  /** Host-only bridge. The browser never connects to a user-supplied origin. */
  readStack?: (path: string) => Promise<LiveAsset | undefined>
  stack?: LiveStack
  current(): Promise<boolean>
}
export type LiveBrowser = { frame(action?: LiveAction): Promise<LiveFrame>; close(): Promise<void> }
/** Only persisted task identities may cross the API. Never accept a branch path. */
export type LiveSource = { toolCallId: string; taskId: string } | { checkId: string }
export type VisualSpec = {
  entry: string; clicks?: string[]; expect?: { selector: string; text: string }
  vision?: { goal: string }; stack?: LiveStack; repairLimit?: number
}
export type VisualFinding = {
  code: 'blank' | 'overflow' | 'covered' | 'clipped' | 'broken-image' | 'runtime' | 'missing' | 'disabled' | 'mismatch' | 'unavailable' | 'vision'
  selector?: string
  detail: string
}
export type VisualScreen = LiveViewport & { issues: VisualFinding[]; steps: number; hash: string; pixels?: number }
export type VisualReview = {
  model: string; verdict: 'pass' | 'revise' | 'unavailable'; summary: string
  issues: { width: number; detail: string }[]; hashes: string[]; inputTokens?: number; outputTokens?: number
}
export type VisualReport = {
  entry: string; digest: string; passed: boolean; screens: VisualScreen[]
  review?: VisualReview; attempts?: number
}

export type LiveRequest =
  | { kind: 'list'; source?: LiveSource }
  | { kind: 'prepare'; entry: string; source?: LiveSource; stack: LiveStack }
  | { kind: 'open'; entry: string; viewport: LiveViewport; source?: LiveSource; stack?: LiveStack; approvedDigest?: string }
  | { kind: 'frame'; token: string; digest: string; action?: LiveAction; refresh?: true }
  | { kind: 'close'; token: string }
export type LiveView = LiveFrame & {
  stack?: LiveStack
  kind: 'view'; token: string; entry: string; digest: string; files: string[]; source?: LiveSource; revision?: string
}
export type LiveResponse = { kind: 'list'; entries: string[]; frameworks?: LiveFramework[]; source?: LiveSource; revision?: string }
  | { kind: 'prepared'; digest: string; files: string[]; source?: LiveSource; revision?: string }
  | LiveView | { kind: 'closed' }
