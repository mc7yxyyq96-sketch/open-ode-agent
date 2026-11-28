import { type AgentSettings, loadSettings } from '@ode/core'
/**
 * A hand-edited ~/.ode/settings.json (or a project's .ode/settings.json) with a JSON mistake made almost every
 * desktop and phone request fail with a 500 and the raw parser text, e.g. starting a new chat showed
 * "Invalid JSON in /home/me/.ode/settings.json: Expected double-quoted property name in JSON at position 18
 * (line 3 column 1)", which reads like a crash in Open Ode Agent. Those requests now answer 409 with one plain sentence
 * naming the file, where the mistake is and the usual cause (code settings_invalid), and the file is left as it was.
 */
const INVALID = /^Invalid JSON in (.+?): ([\s\S]*)$/

export interface SettingsProblem {
  file: string
  /** "line 3 column 1" when the parser said where, otherwise its own words */
  where: string
  error: string
  hint: string
}

/** The plain answer for an error thrown while reading a settings file, or undefined for any other error. */
export function settingsProblem(e: unknown, locale?: string): SettingsProblem | undefined {
  const m = INVALID.exec(e instanceof Error ? e.message : '')
  if (!m) return undefined
  const file = m[1]!
  const raw = m[2]!.trim()
  const lc = /\bline (\d+) column (\d+)\b/.exec(raw)
  const zh = locale?.startsWith('zh')
  const where = lc ? (zh ? `第 ${lc[1]} 行第 ${lc[2]} 列` : `line ${lc[1]} column ${lc[2]}`) : raw
  const tw = locale === 'zh-TW'
  const error = zh
    ? tw
      ? `Open Ode Agent 讀不了 ${file}：它不是有效的 JSON（${where}）。`
      : `Open Ode Agent 读不了 ${file}：它不是有效的 JSON（${where}）。`
    : `Open Ode Agent can't read ${file}: it is not valid JSON (${where}).`
  const hint = zh
    ? tw
      ? '最常見的原因是最後一項後面多了逗號，或少了引號。改好後再試一次；這個檔案沒有被改動。'
      : '最常见的原因是最后一项后面多了逗号，或少了引号。改好后再试一次；这个文件没有被改动。'
    : 'The usual cause is a comma after the last item or a missing quote. Fix it and try again; the file was not changed.'
  // most screens show only the error line, so it carries the usual cause too
  return { file, where, error: zh ? error + hint : `${error} ${hint}`, hint }
}

/**
 * Settings for showing a chat (its memory / lessons switches): when a settings file has a JSON mistake, the chat
 * still opens with the defaults instead of failing as a whole. Starting a turn still refuses with settingsProblem.
 */
export function settingsForView(cwd: string, home: string): AgentSettings {
  try {
    return loadSettings(cwd, home)
  } catch (e) {
    if (settingsProblem(e)) return {}
    throw e
  }
}

/**
 * A chat couldn't be (re)built for a turn: a settings file with a JSON mistake goes to the app's error handler
 * (409 settings_invalid, plain words); anything else stays a 400 with its own message.
 */
export function ensureFailed(e: unknown): { error: string } {
  if (settingsProblem(e)) throw e
  return { error: e instanceof Error ? e.message : String(e) }
}
