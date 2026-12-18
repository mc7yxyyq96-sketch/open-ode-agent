import { ChildTalkError, type TeamCommand, type TeamControl } from '../agents/child-talk'
import type { Session } from './types'

/** Bound to a single Task child. Pausing one reader never blocks the sibling
 * generators or introduces another permission mode. */
export function teamControl(child: Session, own: AbortController, maxSteps: number, notify: (state: TeamControl) => void) {
  let state: TeamControl = 'running'
  let wake: (() => void) | undefined
  let step = 0
  let beforeRequest = false
  function change(next: TeamControl) {
    if (state === next) return
    state = next
    notify(next)
  }
  function command(c: TeamCommand): TeamControl | 'stopping' {
    if (own.signal.aborted) throw new ChildTalkError('busy', 'This team member is stopping.')
    if (c.action === 'stop') {
      own.abort()
      return 'stopping'
    }
    if (c.action === 'pause') {
      if (state === 'running') change('requested')
    } else if (c.action === 'resume') {
      wake?.()
      change('running')
    } else if (c.action === 'redirect') {
      const text = c.text.trim()
      if (!text) throw new ChildTalkError('empty', 'the message is empty')
      if (text.length > 8000) throw new ChildTalkError('too-long', 'keep the message under 8000 characters')
      if (!child.acceptsSteer || (!beforeRequest && step >= maxSteps))
        throw new ChildTalkError('busy', 'This team member cannot accept another instruction.')
      // Use the child's own queue. There is no background fallback if this run
      // ends before the request arrives. A held child stays held until resume.
      child.steer(text)
    } else throw new ChildTalkError('busy', 'Unknown team control.')
    return state
  }
  /** Hold before the next inference, or before a single-step answer is
   * published. In the latter case the normal endTurn steer check still runs. */
  async function boundary(nextStep?: number) {
    if (nextStep !== undefined) step = nextStep
    beforeRequest = nextStep !== undefined
    try {
      while (state === 'requested' && !own.signal.aborted) {
        await new Promise<void>((resolve) => {
          const release = () => {
            own.signal.removeEventListener('abort', release)
            wake = undefined
            resolve()
          }
          wake = release
          own.signal.addEventListener('abort', release, { once: true })
          change('paused')
        })
      }
    } finally {
      beforeRequest = false
    }
  }
  return { state: () => state, command, boundary }
}
