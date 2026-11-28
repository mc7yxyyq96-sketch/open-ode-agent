import { getLocale } from '../i18n'

/**
 * BL-107b slice 8: short durations built in English ("450ms", "1.7s", "3m 05s", "1 m 5 s", "1h 02m") read in the
 * UI language. Each formatter keeps its own English shape (tests and logs rely on it); in Chinese the unit letters
 * become words ("1.7 秒", "3 分 05 秒", "450 毫秒", "1 小时 02 分"). Only call it on a duration string.
 */
const ZH_UNIT: Record<string, string> = { ms: '毫秒', s: '秒', m: '分', h: '小时' }
export function localDuration(en: string): string {
  if (getLocale() !== 'zh-CN') return en
  return en.replace(/(\d+(?:\.\d+)?)\s?(ms|h|m|s)\b/g, (_, n: string, u: string) => `${n} ${ZH_UNIT[u]}`)
}
