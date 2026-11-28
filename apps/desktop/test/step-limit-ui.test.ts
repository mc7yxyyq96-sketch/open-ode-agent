import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale, t } from '../src/renderer/src/i18n'
import { helperActivity } from '../src/renderer/src/lib/helpers'
import { stepLimitContinueText, stepLimitNoticeText } from '../src/renderer/src/lib/step-limit'

afterEach(() => _resetLocale())

describe('step limit copy', () => {
  it('says the task is paused, in Chinese, and Continue is 继续', () => {
    expect(stepLimitNoticeText(12)).toBe('Step limit reached (12 steps). The task is paused.')
    expect(stepLimitContinueText()).toBe('Continue the same task from where it paused at the step limit.')
    _resetLocale({ pref: 'zh-CN' })
    expect(stepLimitNoticeText(12)).toBe('已达到步数上限（12 步），任务暂停')
    expect(t('Continue')).toBe('继续')
    expect(t('Step limit')).toBe('步数上限')
    expect(t('No step cap')).toBe('不限')
    expect(stepLimitContinueText()).toBe('从步数上限停下的地方继续同一个任务。')
  })

  it('BL-277a: sub-agents at once row and the waiting activity have Chinese text', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(t('Sub-agents at once')).toBe('同时运行的子代理')
    expect(t('Automatic')).toBe('自动')
    expect(t('Waiting until fewer sub-agents run')).toBe('等其他子代理先跑完')
    expect(helperActivity('waiting for a sub-agent slot')).toBe('等其他子代理先跑完')
  })
})
