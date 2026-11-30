import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { builtinCommands, parseSlash } from '../src/renderer/src/lib/picker'
import { refineItemState, refineSummary } from '../src/renderer/src/lib/refine'

afterEach(() => _resetLocale())
const item = (x: Record<string, unknown> = {}) => ({ id: 'exp_1', kind: 'rule' as const, title: 'T', text: 'x', status: 'candidate' as const, runs: 1, ready: false, created: true, repeat: false, ...x })

describe('/refine in the desktop app', () => {
  it('is a builtin slash command with an optional focus', () => {
    const cmds = builtinCommands({ modes: [], models: [], canCompact: true, canNew: true, canRefine: true })
    expect(parseSlash('/refine', cmds)).toEqual({ kind: 'refine' })
    expect(parseSlash('/refine the test setup', cmds)).toEqual({ kind: 'refine', note: 'the test setup' })
    expect(parseSlash('/refine', builtinCommands({ modes: [], models: [], canCompact: true, canNew: true }))).toBeNull()
  })

  it('says where each suggestion stands, in English and Chinese', () => {
    _resetLocale({ pref: 'en' })
    expect(refineItemState(item(), 2)).toBe('Candidate · 1/2 chats · needs one more chat and your approval')
    expect(refineItemState(item({ ready: true, runs: 2 }), 2)).toBe('Ready for your approval (2 chats)')
    expect(refineSummary({ model: 'm', items: [item() as never], dropped: [{ title: 'x', reason: 'masked', message: '' }] })).toBe('1 suggestions queued, 1 dropped.')
    _resetLocale({ pref: 'zh-CN' })
    expect(refineItemState(item(), 2)).toBe('候选 · 1/2 次对话 · 还需另一次对话成功并由你批准')
    expect(refineSummary({ model: 'm', items: [], dropped: [] })).toBe('这次对话里没有找到值得沉淀的经验。')
  })
})
