import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { modelProblem, overflowAdvice, problemMessage } from '../../../packages/core/src/model-errors'
import { serverError } from '../src/renderer/src/lib/core-text'

afterEach(() => _resetLocale({ pref: 'en' }))
const line = (status: number, text: string, advice?: 'compacted' | 'failed' | 'off') => ((m) => m + overflowAdvice(advice, m))(problemMessage(modelProblem(status, text)!, status, text))
const overflow = "This model's maximum context length is 65536 tokens. However, you requested 70210 tokens."
const lines = [
  line(400, overflow, 'compacted'),
  line(400, overflow, 'off'),
  line(400, 'prompt is too long', 'failed'),
  line(402, 'Insufficient Balance'),
  line(401, 'Authentication Fails, Your api key is invalid'),
]

describe('refused model requests (core model-errors.ts) in the chat, in the UI language', () => {
  it('English stays byte-identical', () => {
    for (const l of lines) expect(serverError(l)).toBe(l)
  })

  it('every shape reads in Chinese with the limit, what was done and the server’s words kept', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(lines.map((l) => serverError(l))).toEqual([
      `这段对话太长，超出了模型一次能读的长度（上限 65,536 tokens）。已经把前面的对话压缩过了，还是放不下：最新这条消息或某个工具结果本身太大。请把它改短或少附些文件、开个新对话，或换一个上下文更长的模型。服务器原话（400）：${overflow}`,
      `这段对话太长，超出了模型一次能读的长度（上限 65,536 tokens）。自动压缩已关闭：请运行 /compact、开个新对话，或换一个上下文更长的模型。服务器原话（400）：${overflow}`,
      '这段对话太长，超出了模型一次能读的长度。没能压缩对话腾出空间。请开个新对话、把消息改短，或换一个上下文更长的模型。服务器原话（400）：prompt is too long.',
      '模型账户的余额或额度用完了。请到服务商那里充值，或换一个模型。服务器原话（402）：Insufficient Balance',
      '模型服务不接受这个 API 密钥：可能填错了、过期了，或是别家服务的密钥。请在「连接」里检查这个连接的密钥。服务器原话（401）：Authentication Fails, Your api key is invalid',
    ])
    expect(serverError('something new from a model')).toBe('something new from a model')
  })

  // core resilience.ts StreamTimeoutError + engine/slow-chat.ts: the last line of a step that gave up on a model that sent nothing
  it('a model that sent nothing in time: the give-up line and the advice for a long chat read in Chinese', () => {
    const gaveUp = [
      'No response from the model after 90s (gave up after 4 retries)',
      'The model stream went quiet for 120s (gave up after 1 retry)',
      'No response from the model after 90s (retry budget used up)',
      'No response from the model after 90s',
      'No response from the model after 90s (gave up after 4 retries). This chat is long, which can keep the model from answering in time, and automatic compaction is off: run /compact or start a new chat.',
    ]
    for (const l of gaveUp) expect(serverError(l)).toBe(l)
    _resetLocale({ pref: 'zh-CN' })
    expect(gaveUp.map((l) => serverError(l))).toEqual([
      '模型 90 秒内没有任何回应（重试 4 次后放弃）',
      '模型的输出停了 120 秒没有动静（重试 1 次后放弃）',
      '模型 90 秒内没有任何回应（重试次数已用完）',
      '模型 90 秒内没有任何回应',
      '模型 90 秒内没有任何回应（重试 4 次后放弃）。这个对话很长，模型可能来不及回应，而自动压缩已关闭：请运行 /compact，或开个新对话。',
    ])
  })
})
