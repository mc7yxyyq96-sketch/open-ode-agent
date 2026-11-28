// BL-246: the composer's "Don't remember this message" switch and the "Not remembered" tag on user messages
// (pure logic, tested in test/no-remember.test.ts)
import type { MemoryChip } from './memory'
import { t } from '../i18n'

/** the switch is offered while this chat uses memory (with memory off nothing is remembered anyway) */
export const offerNoRemember = (chip: MemoryChip | undefined): boolean => !!chip?.on

/** the switch button's tooltip, by state */
export function noRememberTitle(armed: boolean): string {
  return armed
    ? t('On: your next message won’t be remembered. Click to remember it as usual.')
    : t('Don’t remember this message: nothing from it is suggested or saved as a memory. Only the next message.')
}

/** the tag under a user message that asked not to be remembered, and why */
export function notRememberedTag(by: 'switch' | 'words'): { label: string; title: string } {
  return {
    label: t('Not remembered'),
    title:
      by === 'switch'
        ? t('Sent with “Don’t remember this message” on: nothing from it was suggested or saved as a memory.')
        : t('You asked in the message not to remember it: nothing from it was suggested as a memory.'),
  }
}

/**
 * The switch is for one message: it stays on for the chat it was turned on in until a message goes out there
 * (switching chats hides it; coming back shows it again). Returns whether `sid`'s next message is sent with it.
 */
export const noRememberArmed = (armedFor: string | null | undefined, sid: string | undefined): boolean => !!sid && armedFor === sid
