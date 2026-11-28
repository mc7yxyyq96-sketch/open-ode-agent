import { t } from '../i18n'

/** English is the key; zh-CN reads 已达到步数上限（N 步），任务暂停. */
export function stepLimitNoticeText(n: number): string {
  return t('Step limit reached ({n} steps). The task is paused.', { n })
}

/** What the Continue button sends, in the interface language. */
export function stepLimitContinueText(): string {
  return t('Continue the same task from where it paused at the step limit.')
}
