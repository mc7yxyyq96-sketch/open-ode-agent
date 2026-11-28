// BL-112: which language the agent replies in (sidebar language menu + palette). Pure, no React.
// The setting lives in ~/.ode/settings.json (`replyLanguage`): `auto` follows the interface language,
// `match` adds no hint (the model mirrors the user's messages), or a fixed tag.
import type { ReplyLanguageResponse } from '@ode/server'
import { LOCALE_NAME, LOCALES, t, type LangPref, type Locale } from '../i18n'

export type ReplyChoice = 'auto' | 'match' | Locale | (string & {})
export const REPLY_PREFIX = 'reply:'
export const UI_PREFIX = 'ui:'

/** Native names for tags outside the UI locales (what the core prompt also understands). */
const OTHER_NAMES: Record<string, string> = { 'zh-TW': '繁體中文', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', pt: 'Português', ru: 'Русский' }
export const replyTagName = (tag: string) => (LOCALE_NAME as Record<string, string>)[tag] ?? OTHER_NAMES[tag] ?? tag

/** The current setting, `auto` when unknown (server not reached yet). */
export const replySetting = (r: ReplyLanguageResponse | undefined): string => r?.setting || 'auto'

/** Short text for the trigger tooltip / palette hint: the language replies use now. */
export function replySummary(r: ReplyLanguageResponse | undefined, ui: Locale): string {
  const s = replySetting(r)
  if (s === 'match') return t('Same as my messages')
  if (s === 'auto') return ui === 'en' ? t('Same as my messages') : LOCALE_NAME[ui]
  return replyTagName(s)
}

export interface LangMenuItem {
  id: string
  label: string
  hint?: string
  section: string
  checked: boolean
  description?: string
}

/** The sidebar language menu: interface language, then which language the agent replies in. */
export function languageMenuItems(o: { pref: LangPref; system: Locale; locale: Locale; reply?: ReplyLanguageResponse }): LangMenuItem[] {
  const ui = t('Interface')
  const rs = t('Agent replies')
  const s = replySetting(o.reply)
  const items: LangMenuItem[] = [
    { id: `${UI_PREFIX}system`, section: ui, label: t('Match system'), hint: LOCALE_NAME[o.system], checked: o.pref === 'system' },
    ...LOCALES.map((l) => ({ id: `${UI_PREFIX}${l}`, section: ui, label: LOCALE_NAME[l], checked: o.pref === l })),
    { id: `${REPLY_PREFIX}auto`, section: rs, label: t('Follow interface'), hint: o.locale === 'en' ? undefined : LOCALE_NAME[o.locale], checked: s === 'auto' },
    { id: `${REPLY_PREFIX}match`, section: rs, label: t('Same as my messages'), checked: s === 'match' },
    ...LOCALES.map((l) => ({ id: `${REPLY_PREFIX}${l}`, section: rs, label: LOCALE_NAME[l], hint: t('fixed'), checked: s === l })),
  ]
  // a tag saved by the CLI (`/lang ja --save`) or by hand stays visible and checked
  if (s !== 'auto' && s !== 'match' && !(LOCALES as string[]).includes(s)) items.push({ id: `${REPLY_PREFIX}${s}`, section: rs, label: replyTagName(s), hint: t('fixed'), checked: true })
  if (o.reply?.project) {
    const last = items[items.length - 1]!
    last.description = t('This folder pins {name}', { name: o.reply.project === 'match' ? t('Same as my messages') : o.reply.project === 'auto' ? t('Follow interface') : replyTagName(o.reply.project) })
  }
  return items
}

/** Menu id → what to do. */
export function parseLangMenuId(id: string): { ui: LangPref } | { reply: ReplyChoice } | undefined {
  if (id.startsWith(UI_PREFIX)) {
    const v = id.slice(UI_PREFIX.length)
    return v === 'system' || (LOCALES as string[]).includes(v) ? { ui: v as LangPref } : undefined
  }
  if (id.startsWith(REPLY_PREFIX)) {
    const v = id.slice(REPLY_PREFIX.length)
    return v ? { reply: v } : undefined
  }
  return undefined
}

/** Palette entries: one per reply choice (UI locales + auto + match). */
export const REPLY_CHOICES: ReplyChoice[] = ['auto', 'match', ...LOCALES]
export const replyChoiceLabel = (c: ReplyChoice) => (c === 'auto' ? t('Follow interface') : c === 'match' ? t('Same as my messages') : replyTagName(c))
