// /refine result card text (pure, unit-tested)
import type { RefineResponse } from '@ode/server'
import { t } from '../i18n'

export const REFINE_KIND_LABEL: Record<RefineResponse['items'][number]['kind'], string> = { rule: 'Rule', skill: 'Skill', role: 'Sub-agent role', 'tool-note': 'Tool note' }

/** one line under a suggestion: where it stands in the candidate queue */
export function refineItemState(i: RefineResponse['items'][number], minRuns: number): string {
  if (i.status === 'active') return t('Already in use; this chat adds evidence')
  if (i.status === 'retired') return t('Matches a retired lesson; it stays retired')
  if (i.ready) return t('Ready for your approval ({runs} chats)', { runs: i.runs })
  return t('Candidate · {runs}/{min} chats · needs one more chat and your approval', { runs: i.runs, min: minRuns })
}

export function refineSummary(r: RefineResponse): string {
  if (!r.items.length && !r.dropped.length) return t('Nothing reusable found in this chat.')
  if (!r.items.length) return t('No suggestion kept ({n} dropped).', { n: r.dropped.length })
  return r.dropped.length ? t('{n} suggestions queued, {d} dropped.', { n: r.items.length, d: r.dropped.length }) : t('{n} suggestions queued as candidates.', { n: r.items.length })
}

export const REFINE_DROP_LABEL: Record<RefineResponse['dropped'][number]['reason'], string> = {
  masked: 'referred to a masked value',
  secret: 'looked like a secret',
  invalid: 'not a valid lesson',
  deleted: 'you deleted a similar lesson',
  'over-limit': 'more than 3 suggestions',
}
