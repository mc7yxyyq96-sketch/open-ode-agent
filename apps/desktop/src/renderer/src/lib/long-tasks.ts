import { t } from '../i18n'

/** SA-03: "Off" / "30 s" / "1 min" for the Long tasks picks */
export function longTaskChoiceLabel(ms: number): string {
  if (!ms) return t('Off (stop at the timeout)')
  if (ms % 60_000 === 0) return t('{n} min', { n: ms / 60_000 })
  return t('{n} s', { n: ms / 1000 })
}
