// NS-b wire types: talk to a sub-agent (steer / wake up / stop) and its live state in the agents list.

// SubagentSummary gets its NS-b fields by declaration merging so protocol-chat.ts (at its size cap) stays untouched;
// re-exported through protocol-rewind.ts → protocol-sessions.ts → protocol.ts.
declare module './protocol-chat' {
  interface SubagentSummary extends ChildAgentLiveFields {}
}

/** NS-b: extra fields on SubagentSummary */
export interface ChildAgentLiveFields {
  /** running now as `foreground` (inside the parent's turn) or as a background `helper` (h-N) */
  live?: 'foreground' | 'helper'
  helper?: string
  /** times you woke it up with a follow-up */
  followUps?: number
  /** NS-d: a sub-agent of a sub-agent — its level (2, 3) and the sub-agent that started it */
  depth?: number
  parentAgentId?: string
}

/** POST /api/sessions/:id/agents/:childId/message — steer a running sub-agent or wake an ended one up */
export interface ChildMessageBody {
  text: string
}
export interface ChildMessageResponse {
  result: { kind: 'steered'; how: 'foreground' | 'helper'; helper?: string } | { kind: 'resumed'; helper: string }
}
/** POST /api/sessions/:id/agents/:childId/stop */
export interface ChildStopResponse {
  stopped: boolean
}
