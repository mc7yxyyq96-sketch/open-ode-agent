/**
 * 可对话的子会话: talking to a sub-agent (Task child) from the parent chat — its state, the result of a message,
 * and why a message or stop was refused. The runners live in engine/subagents.ts.
 */
export type TeamControl = 'running' | 'requested' | 'paused'
export type TeamCommand = { action: 'pause' | 'resume' | 'stop' } | { action: 'redirect'; text: string }
export type TeamControlEvent = { type: 'subagent.control'; agentId: string; toolCallId: string; control: TeamControl }
export type ChildState = { state: 'running'; how: 'foreground'; control?: TeamControl } | { state: 'running'; how: 'helper'; helper: string } | { state: 'ended' }
export type ChildMessageResult = { kind: 'steered'; how: 'foreground' } | { kind: 'steered'; how: 'helper'; helper: string } | { kind: 'resumed'; helper: string }
export type ChildTalkCode = 'not-found' | 'empty' | 'too-long' | 'busy' | 'role' | 'model' | 'gone' | 'limit'

export class ChildTalkError extends Error {
  constructor(
    readonly code: ChildTalkCode,
    message: string,
  ) {
    super(message)
  }
}
