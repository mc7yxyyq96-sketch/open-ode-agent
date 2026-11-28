// INV-7g: the bell's 待处理 group loads GET /api/waiting (the phone's list) whenever the App's activity stream moves —
// the App's own debounced list refresh calls `loadWaiting` — so both show the same number. No polling of its own.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentClient } from '@ode/client'
import type { WaitingResponse } from '@ode/server'

export function useWaitingBell(client: AgentClient | undefined) {
  const [list, setList] = useState<WaitingResponse>()
  const seq = useRef(0)
  useEffect(() => setList(undefined), [client])
  const loadWaiting = useCallback(
    async (c: AgentClient | undefined = client) => {
      if (!c) return
      const n = ++seq.current
      try {
        const r = await c.waiting()
        if (n === seq.current) setList(r)
      } catch {
        /* an older computer without /api/waiting: the bell keeps its per-chat list */
      }
    },
    [client],
  )
  return { waitingNow: list, loadWaiting }
}
export { bellCount } from '../lib/waiting-bell'
