// full-window pages and dialogs load on first use, so their code is not parsed before the
// first paint. Each export renders like the real component (same props); while its chunk loads
// (a few ms from the app bundle) it renders nothing. `prefetchPages()` warms them when the app is idle,
// so the first open is instant too.
import { lazy, Suspense, type ComponentType, type JSX } from 'react'

type AnyComp = ComponentType<any>
type PropsOf<C> = C extends ComponentType<infer P> ? P : never
const loaders: (() => Promise<unknown>)[] = []

/** A lazily loaded named export of a module, wrapped in its own Suspense boundary. */
export function lazyPage<M, K extends keyof M>(load: () => Promise<M>, name: K): (props: PropsOf<M[K]>) => JSX.Element {
  let p: Promise<M> | undefined
  const once = () => (p ??= load())
  loaders.push(once)
  const L = lazy(() => once().then((m) => ({ default: m[name] as AnyComp })))
  const Page = (props: PropsOf<M[K]>) => (
    <Suspense fallback={null}>
      <L {...(props as object)} />
    </Suspense>
  )
  Page.displayName = `Lazy(${String(name)})`
  return Page
}

export const UsageDialog = lazyPage(() => import('./Usage'), 'UsageDialog')
export const ExtensionsPage = lazyPage(() => import('./Extensions'), 'ExtensionsPage')
export const ConnectionsPage = lazyPage(() => import('./Connections'), 'ConnectionsPage')
export const RoleModelsPage = lazyPage(() => import('./RoleModels'), 'RoleModelsPage')
export const SandboxPage = lazyPage(() => import('./Sandbox'), 'SandboxPage')
export const CodeIndexPage = lazyPage(() => import('./CodeIndex'), 'CodeIndexPage')
export const LanguageServersPage = lazyPage(() => import('./LanguageServers'), 'LanguageServersPage')
export const ReviewDialog = lazyPage(() => import('./Review'), 'ReviewDialog')
// the Git side panel loads when the panel is first opened
export const SecuritySettingsPage = lazyPage(() => import('./SecuritySettings'), 'SecuritySettingsPage')
export const SelfImprovePage = lazyPage(() => import('./SelfImprove'), 'SelfImprovePage')
export const GitPanel = lazyPage(() => import('./Git'), 'GitPanel')
export const RewindDialog = lazyPage(() => import('./Rewind'), 'RewindDialog')

/** Number of lazily loaded pages (tests). */
export const lazyPageCount = () => loaders.length

/** Load every page chunk in the background (call once the first screen is up). Errors are ignored: opening the page retries. */
export function prefetchPages(): Promise<void> {
  return Promise.all(loaders.map((l) => l().catch(() => undefined))).then(() => undefined)
}
