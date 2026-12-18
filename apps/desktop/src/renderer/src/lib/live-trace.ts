import type { LiveAction, LiveTarget, LiveView } from '@ode/core'
import { maskOutput } from './mask'

export type Command = LiveAction | 'refresh'
type Step = Pick<LiveTarget, 'selector' | 'tag'>
export type Journey = {
  clicks: Step[]; check: Step; expected: string; entry: string; width: number; height: number
}
export const maxClicks = 10
export function identify(hit?: LiveTarget): Step | undefined {
  if (!hit?.selector || hit.selector.length > 512 || maskOutput(hit.selector) !== hit.selector ||
      /^(input|textarea|select|option|html|body|iframe|canvas)$/i.test(hit.tag)) return
  return { selector: hit.selector, tag: hit.tag }
}

export type Replay = {
  path: Journey; digest: string; token: string; cursor: number
  command?: Command; actual?: string
  outcome?: 'pass' | 'changed' | 'missing' | 'different' | 'timeout' | 'error'
}
export function replay(path: Journey, view: LiveView): Replay {
  if (path.entry !== view.entry || path.width !== view.width || path.height !== view.height ||
      path.clicks.length > maxClicks || !path.expected.trim()) throw Error('Incompatible preview check')
  return { path, digest: view.digest, token: view.token, cursor: 0, command: 'refresh' }
}
function same(a: Command, b: Command) {
  if (a === 'refresh' || b === 'refresh') return a === b
  if (a.kind === 'locate') return b.kind === a.kind && b.selector === a.selector
  if (a.kind === 'click') return b.kind === 'click' && b.x === a.x && b.y === a.y && b.expectedSelector === a.expectedSelector
  if (a.kind === 'pick') return b.kind === 'pick' && b.x === a.x && b.y === a.y
  return false
}

export function advance(run: Replay, next: LiveView, action?: Command): Replay {
  if (!run.command) return run
  const { token, digest, path, cursor, command } = run
  const end = (outcome: Replay['outcome'], actual?: string): Replay => ({ ...run, command: undefined, outcome, actual })
  if (next.token !== token || next.digest !== digest || next.entry !== path.entry ||
      next.width !== path.width || next.height !== path.height) return end('changed')
  if (!action || !same(command, action)) return run
  if (next.errors) return end('error')
  const locate = (index: number): Replay => ({
    ...run, cursor: index, command: { kind: 'locate', selector: (path.clicks[index] ?? path.check).selector },
  })
  if (action === 'refresh') return locate(0)
  const hit = next.target
  const planned = path.clicks[cursor] ?? path.check
  if (!hit || hit.selector !== planned.selector || hit.tag !== planned.tag) return end('missing')
  if (cursor === path.clicks.length) {
    const actual = maskOutput(hit.label).trim()
    return end(actual && actual === path.expected.trim() ? 'pass' : 'different', actual)
  }
  if (action.kind === 'locate') {
    const x = Math.floor((Math.max(0, hit.x) + Math.min(path.width, hit.x + hit.width)) / 2)
    const y = Math.floor((Math.max(0, hit.y) + Math.min(path.height, hit.y + hit.height)) / 2)
    if (x < 0 || y < 0 || x >= path.width || y >= path.height) return end('missing')
    // Confirm the hit at the new position before issuing the actual click.
    return { ...run, command: { kind: 'pick', x, y } }
  }
  if (action.kind === 'pick') return { ...run, command: { kind: 'click', x: action.x, y: action.y, expectedSelector: planned.selector } }
  if (action.kind === 'click') return locate(cursor + 1)
  return end('missing')
}
