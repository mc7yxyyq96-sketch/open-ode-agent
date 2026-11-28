/**
 * BL-112: which language the agent writes its replies in.
 *
 * The `replyLanguage` setting is one of:
 * - `auto` (default): follow the client's interface language (the desktop UI language, or LANG/LC_* in the CLI).
 *   An English interface adds no hint, so the model keeps answering in the language the user writes in.
 * - `match`: never add a hint (the model mirrors the user's message).
 * - a language tag such as `zh-CN`, `zh-TW`, `en` or `ja`: always reply in that language.
 */

import fs from 'node:fs'
import path from 'node:path'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export type ReplyLanguageSource = 'setting' | 'ui' | 'flag'

export interface ReplyLanguage {
  /** normalized tag, e.g. `zh-CN` */
  tag: string
  /** where it came from: the settings file / CLI flag (fixed) or the interface language (`auto`) */
  source: ReplyLanguageSource
}

/** English names (with the native name) for the prompt; unknown tags are named by the tag itself */
export const REPLY_LANGUAGE_NAMES: Record<string, string> = {
  'zh-CN': 'Simplified Chinese (简体中文)',
  'zh-TW': 'Traditional Chinese (繁體中文)',
  en: 'English',
  ja: 'Japanese (日本語)',
  ko: 'Korean (한국어)',
  fr: 'French (français)',
  de: 'German (Deutsch)',
  es: 'Spanish (español)',
  pt: 'Portuguese (português)',
  ru: 'Russian (русский)',
}

const TAG = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8}){0,3}$/

/**
 * A locale string from a browser (`zh-CN`, `zh-Hans-CN`, `en-US`) or a POSIX env var (`zh_CN.UTF-8`, `C`) as a
 * short tag: Chinese collapses to `zh-CN` / `zh-TW` (Hant, TW, HK, MO), English and other languages to the
 * language part (`en`, `ja`, `pt`). Undefined for `C`, `POSIX` and anything that isn't a locale.
 */
export function normalizeLocale(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().split(/[.@:]/)[0]!
  if (!s || /^(c|posix)$/i.test(s) || !TAG.test(s)) return undefined
  const parts = s.split(/[-_]/)
  const lang = parts[0]!.toLowerCase()
  if (lang === 'zh') {
    const rest = parts.slice(1).map((p) => p.toLowerCase())
    return rest.some((p) => p === 'hant' || p === 'tw' || p === 'hk' || p === 'mo') ? 'zh-TW' : 'zh-CN'
  }
  return lang
}

/** The CLI's interface language from the environment: LC_ALL, then LC_MESSAGES, then LANG (like gettext). */
export function localeFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const k of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const v = env[k]
    if (v && v.trim()) return normalizeLocale(v)
  }
  return undefined
}

/** A `replyLanguage` value as written in settings / a flag / the API: `auto`, `match` or a normalized tag; else undefined. */
export function cleanReplyLanguage(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  if (/^(auto|match)$/i.test(t)) return t.toLowerCase()
  return normalizeLocale(t)
}

/**
 * The language replies should use, if any. `setting` is the `replyLanguage` value (or a CLI flag), `uiLocale` the
 * client's interface language. Undefined means "no hint".
 */
export function resolveReplyLanguage(setting: string | undefined, uiLocale: string | undefined, fixedSource: ReplyLanguageSource = 'setting'): ReplyLanguage | undefined {
  const s = cleanReplyLanguage(setting) ?? 'auto'
  if (s === 'match') return undefined
  if (s !== 'auto') return { tag: s, source: fixedSource }
  const ui = normalizeLocale(uiLocale)
  if (!ui || ui === 'en') return undefined
  return { tag: ui, source: 'ui' }
}

export function replyLanguageName(tag: string): string {
  return REPLY_LANGUAGE_NAMES[tag] ?? tag
}

/** The system prompt paragraph for a reply language. */
export function replyLanguagePrompt(l: ReplyLanguage): string {
  const name = replyLanguageName(l.tag)
  const why = l.source === 'ui' ? `The user's interface is in ${name}.` : `The user asked for replies in ${name}.`
  return `Language: ${why} Write your replies, explanations, plans, summaries and questions to the user in ${name}${
    l.source === 'ui' ? ' unless the user writes to you in another language or asks for a different one' : ' unless the user asks for a different one in the conversation'
  }. Keep code, identifiers, file paths, commands, tool input, logs and quoted error messages exactly as they are, and write code comments, docs and commit messages in the language the project already uses.`
}

/**
 * Save `replyLanguage` in a settings file (the user's ~/.ode/settings.json). `auto` or null removes the key (auto
 * is the default). Throws on a value that is not auto / match / a language tag, or on a file that isn't a JSON object.
 */
export function saveReplyLanguage(file: string, value: string | null): string {
  const v = value === null ? 'auto' : cleanReplyLanguage(value)
  if (!v) throw new Error('replyLanguage must be "auto", "match" or a language tag such as zh-CN or en')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  if (v === 'auto') delete s.replyLanguage
  else s.replyLanguage = v
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return v
}
