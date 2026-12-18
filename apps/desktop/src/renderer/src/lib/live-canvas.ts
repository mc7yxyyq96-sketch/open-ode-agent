import type { AgentClient } from '@ode/client'
import type { LiveAction, LiveRequest, LiveSource, LiveStack, LiveTarget, LiveView, LiveViewport } from '@ode/core'

type Box = LiveViewport & { left: number; top: number }

// Map CSS pixels through the displayed JPEG itself. Scale X and Y separately
// to handle fractional device zoom and a panel resize during a session.
export function livePoint(view: LiveViewport, box: Box, clientX: number, clientY: number) {
  const x = (clientX - box.left) / box.width
  const y = (clientY - box.top) / box.height
  if (!(box.width > 0 && box.height > 0 && x >= 0 && x < 1 && y >= 0 && y < 1)) return
  return { x: Math.floor(x * view.width), y: Math.floor(y * view.height) }
}

export function targetBox(view: LiveViewport, target: LiveTarget) {
  const left = Math.max(0, target.x)
  const top = Math.max(0, target.y)
  const width = Math.min(view.width, target.x + target.width) - left
  const height = Math.min(view.height, target.y + target.height) - top
  if (!(width > 0 && height > 0)) return
  return { left: left / view.width * 100 + '%', top: top / view.height * 100 + '%',
    width: width / view.width * 100 + '%', height: height / view.height * 100 + '%' }
}

export const screens = {
  desktop: { width: 1024, height: 720 },
  mobile: { width: 390, height: 780 },
}

export const errorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'network'

// Source identity is separate from the preview token and digest: two folds
// can legitimately produce byte-identical projects.
export const sourceKey = (source?: LiveSource): string => source === undefined ? 'main'
  : typeof source !== 'object' || !source ? 'invalid'
  : 'checkId' in source ? JSON.stringify([source.checkId])
  : JSON.stringify([source.toolCallId, source.taskId])

export type PreviewSource = 'page' | 'trace' | 'anchor'
type Pending = { digest: string; action?: LiveAction; refresh?: true; source?: PreviewSource }
type Hooks = {
  view(next: LiveView, action?: LiveAction | 'refresh', source?: PreviewSource): void
  notice(code: string): void
  failed(code: string): void
}

// One request at a time, including while a user is typing into a running app.
// A stale click, scroll or text input must never be replayed on changed code.
export function startPreview(client: AgentClient, sid: string, entry: string, viewport: LiveViewport, hooks: Hooks,
  origin?: LiveSource, isThumbnail?: () => boolean, launch?: { stack: LiveStack; approvedDigest: string }) {
  let active = true
  let requesting = false
  let paused = false
  let fastUntil = 0
  let token: string | undefined
  let digest = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const queue: Pending[] = []
  const controller = new AbortController()
  const close = (value: string) => void client.livePreview(sid, { kind: 'close', token: value }).catch(() => {})
  function dispose() {
    if (!active) return
    active = false
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', wake)
    queue.length = 0
    controller.abort()
    if (token) close(token)
  }
  function wake() {
    clearTimeout(timer)
    if (document.hidden) {
      queue.length = 0
      fastUntil = 0
      return
    }
    if (!active || !token || paused || requesting) return
    const input = queue.shift()
    if (input && input.digest !== digest) {
      queue.length = 0
      hooks.notice('live_stale')
    }
    if (input?.digest === digest) {
      const { source, ...wire } = input
      fastUntil = Date.now() + 2000
      void request({ kind: 'frame', token, ...wire }, source)
    } else void request({ kind: 'frame', token, digest })
  }
  async function request(req: Extract<LiveRequest, { kind: 'frame' | 'open' }>, source?: PreviewSource) {
    requesting = true
    try {
      // Collect even a late open token so a closed panel never leaks a browser.
      const reply = await client.livePreview(sid, req, req.kind === 'open' ? undefined : controller.signal)
      if (!active) {
        if (req.kind === 'open' && reply.kind === 'view') close(reply.token)
        return
      }
      if (req.kind === 'open' && reply.kind === 'view') token = reply.token
      if (reply.kind !== 'view' || !token || reply.token !== token || reply.entry !== entry ||
          sourceKey(reply.source) !== sourceKey(origin) || reply.width !== viewport.width || reply.height !== viewport.height || !reply.jpeg || !reply.digest)
        throw { code: 'live_invalid' }
      if (launch && (reply.digest !== launch.approvedDigest || !reply.stack || reply.stack.frontend !== launch.stack.frontend ||
          reply.stack.backend !== launch.stack.backend || JSON.stringify(reply.stack.files ?? []) !== JSON.stringify(launch.stack.files ?? [])))
        throw { code: 'live_changed' }
      const changed = !!digest && digest !== reply.digest
      if (changed && queue.length) {
        queue.length = 0
        hooks.notice('live_stale')
      }
      digest = reply.digest
      hooks.view(reply, !changed && req.kind === 'frame' ? req.refresh ? 'refresh' : req.action : undefined, source)
    } catch (err) {
      if (!active) return
      const code = errorCode(err)
      if (req.kind === 'frame' && (code === 'live_stale' || code === 'live_busy')) {
        queue.length = 0
        hooks.notice(code)
      } else {
        dispose()
        hooks.failed(code)
      }
    } finally {
      requesting = false
      if (active && !paused && !document.hidden) timer = setTimeout(wake, queue.length ? 0 : Date.now() < fastUntil ? 80 : isThumbnail?.() ? 1800 : 380)
    }
  }

  document.addEventListener('visibilitychange', wake)
  void request({ kind: 'open', entry, viewport, ...(origin ? { source: origin } : {}), ...launch })
  return {
    dispose,
    pause(value: boolean) {
      if (paused === value) return
      paused = value
      if (paused) queue.length = 0
      wake()
    },
    send(input: Pending) {
      if (!active || !token || paused || document.hidden) return
      if (input.digest !== digest) return hooks.notice('live_stale')
      const previous = queue.at(-1)?.action
      const action = input.action
      if (previous?.kind === 'scroll' && action?.kind === 'scroll') {
        previous.deltaY = Math.max(-4000, Math.min(4000, previous.deltaY + action.deltaY))
      } else if (previous?.kind === 'type' && action?.kind === 'type' && previous.text.length + action.text.length <= 2048) {
        previous.text += action.text
      } else if (queue.length < 32) queue.push(input)
      else return hooks.notice('live_busy')
      wake()
    },
  }
}
