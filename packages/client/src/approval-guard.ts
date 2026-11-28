// BL-220: double-press guard for approvals and questions (desktop).
// A quick second press used to land on the NEXT approval (it appears where the first one was, or takes the keyboard
// focus), approving a command nobody had read. Two rules:
//  1. a card ignores presses for APPROVAL_ARM_MS after it appears, and
//  2. any approval ignores presses for APPROVAL_ARM_MS after an approval in the same window was answered.
// A card that was answered keeps its buttons locked until the server confirms (no second POST for the same request).

/** how long a fresh approval (or one right after another was answered) ignores presses */
export const APPROVAL_ARM_MS = 600

/** whether a press at `now` should count; `shownAt` = when this card appeared, `lastAnsweredAt` = last answer in this window */
export function approvalPressAllowed(now: number, shownAt: number, lastAnsweredAt = 0, armMs = APPROVAL_ARM_MS): boolean {
  return now - Math.max(shownAt, lastAnsweredAt) >= armMs
}

/** ms left before presses count (0 when ready) */
export function approvalArmLeft(now: number, shownAt: number, lastAnsweredAt = 0, armMs = APPROVAL_ARM_MS): number {
  return Math.max(0, armMs - (now - Math.max(shownAt, lastAnsweredAt)))
}

/** the server's 409 for an approval / question answered a moment ago (double press, or another window answered first) */
export function isAlreadyAnswered(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'already_answered'
}

let lastAnswered = 0
/** shared across every approval card in this window */
export const approvalClock = {
  answered(at = Date.now()) {
    lastAnswered = at
  },
  lastAnsweredAt() {
    return lastAnswered
  },
  /** tests */
  reset() {
    lastAnswered = 0
  },
}
