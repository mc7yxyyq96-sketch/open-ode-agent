import { expect, it, vi } from 'vitest'
import { LiveSession } from '../src/live-session'

it('buffers tool event timestamps before sending, leaving other events alone', () => {
  const live = new LiveSession('trace', 'mock', 'test', 'default', '/tmp')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  try {
    live.emit({ type: 'tool.call', toolCallId: '1', name: 'Bash', input: {} })
    clock.mockReturnValue(240)
    live.emit({ type: 'permission.result', toolCallId: '1', requestId: 'r1', decision: 'approve' })
    clock.mockReturnValue(741)
    live.emit({ type: 'tool.result', toolCallId: '1', name: 'Bash', output: '', isError: false })
    live.emit({ type: 'message.delta', text: 'done' })
    clock.mockReturnValue(9999)
    expect(live.buffer.map(e => e.toolEventAt)).toEqual([100, 240, 741, undefined])
    expect(live.buffer.map(e => e.seq)).toEqual([1, 2, 3, 4])
  } finally {
    clock.mockRestore()
  }
})
