// BL-204: turning memory / lessons on or off for a chat while the agent works — the switch note on the Memory and
// Experience pages, and the chat row that says the switch reached the agent (pure logic, test/learning-switch-ui.test.ts)
import type { ChatItem } from '@ode/client'
import { t, tn } from '../i18n'

export type LearningSwitchedItem = Extract<ChatItem, { kind: 'learning-switched' }>

/** the line under a chat's memory / lessons switch: nothing when idle; while a turn runs, when the change lands */
export function switchTimingNote(s: { busy?: boolean; learningPending?: boolean } | undefined): string {
  if (!s?.busy) return ''
  return s.learningPending ? t('Switching at the agent’s next step…') : t('Changes apply from the agent’s next step.')
}

/** which part the row is about: memory wins (turning memory off turns lessons off with it) */
export const switchedPart = (it: Pick<LearningSwitchedItem, 'changed'>): 'memory' | 'experience' => (it.changed.includes('memory') ? 'memory' : 'experience')

export function learningSwitchedHead(it: LearningSwitchedItem): string {
  if (switchedPart(it) === 'memory') return it.memory ? t('Memory back on for this chat from this step') : t('Memory off for this chat from this step')
  return it.experience ? t('Lessons back on for this chat from this step') : t('Lessons off for this chat from this step')
}

export function learningSwitchedDetail(it: LearningSwitchedItem): string {
  const mems = tn(it.memories, '{n} memory', '{n} memories')
  const less = tn(it.lessons, '{n} lesson', '{n} lessons')
  if (switchedPart(it) === 'memory') {
    if (!it.memory) return t('Saved memories and lessons are left out and nothing new is saved. Nothing is deleted.')
    if (!it.memories && !it.lessons) return t('No saved memories or lessons apply here yet; it can remember new things again.')
    return it.experience ? t('{mems} · {less} in use; it can remember new things again.', { mems, less }) : t('{mems} in use; lessons stay off for this chat.', { mems })
  }
  if (!it.experience) return it.memories ? t('Approved lessons are left out and it won’t propose new ones here. {mems} still in use.', { mems }) : t('Approved lessons are left out and it won’t propose new ones here.')
  return it.lessons ? t('{less} in use; it can propose new ones again.', { less }) : t('No approved lessons apply here yet; it can propose new ones again.')
}

export const learningSwitchedFoot = () => t('It switched from its next step; it didn’t wait for the next message.')

/**
 * what the row offers now. `now` is the chat's current switches; a row that no longer matches them says so, and only the
 * last switch row can be turned back (an older one would undo something it doesn't show).
 */
export function learningSwitchedState(
  it: LearningSwitchedItem,
  now: { memory?: boolean; experience?: boolean; busy?: boolean; learningPending?: boolean } | undefined,
  last: boolean,
): { since?: string; action?: { label: string; value: boolean } } {
  const part = switchedPart(it)
  const was = part === 'memory' ? it.memory : it.experience
  const cur = part === 'memory' ? now?.memory : now?.experience
  if (cur !== undefined && cur !== was) return { since: now?.learningPending ? t('Switching back at the next step…') : was ? t('Turned off again since') : t('Turned back on since') }
  if (!last || cur === undefined) return {}
  // lessons can't be turned back on while memory is off in this chat
  if (part === 'experience' && !was && now?.memory === false) return {}
  return { action: { label: part === 'memory' ? (was ? t('Turn memory off again') : t('Turn memory back on')) : was ? t('Turn lessons off again') : t('Turn lessons back on'), value: !was } }
}

/** the id of the last switch row (only it gets the turn-back button) */
export function lastSwitchedId(items: readonly ChatItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === 'learning-switched') return items[i]!.id
  return undefined
}
