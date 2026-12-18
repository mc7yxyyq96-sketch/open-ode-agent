import type { SessionDetail } from '@ode/server'

// The same session may be reopened while a request is in flight. Its id alone
// cannot identify a particular viewing, nor distinguish repeated selections.
export function sessionResponses(view: { current?: string }, generation: { current: number }) {
  const latest = { model: 0, mode: 0 }
  return (id: string | undefined, setting?: keyof typeof latest) => {
    const opened = generation.current
    if (view.current !== id) return () => false
    const request = setting && ++latest[setting]
    return (reply?: SessionDetail) => generation.current === opened && view.current === id &&
      (!setting || request === latest[setting]) && (!reply || reply.meta.id === id)
  }
}

export function applyModelDetail(current: SessionDetail | undefined, reply: SessionDetail) {
  if (current?.meta.id !== reply.meta.id) return current
  const { model, thinking } = reply.meta
  const { context, vision, visionRelay } = reply
  return { ...current, meta: { ...current.meta, model, thinking }, context, vision, visionRelay }
}

// A failed request must leave the original recovery action available. A second
// interruption received during the request belongs to a different turn.
export async function acknowledgeInterrupted(
  session: SessionDetail, submit: () => Promise<unknown>, current: () => boolean,
  update: (reduce: (detail?: SessionDetail) => SessionDetail | undefined) => void,
) {
  await submit()
  if (!session.interrupted || !current()) return
  update(detail => detail?.meta.id === session.meta.id && detail.interrupted === session.interrupted
    ? { ...detail, interrupted: undefined } : detail)
}
