/**
 * BL-composer-character: badge on "+" for items still folded into the menu
 * (skills / layout / no-remember / attach). ui-simple: sandbox and memory are in "+" too and show on the bar
 * only while they need you; the dot marks a layout that differs from the default (DEFAULT_MODE_LAYOUT), not the default.
 */
import { DEFAULT_MODE_LAYOUT } from './mode-layout'
import type { CodingLayout } from './mode-layout'

export type ComposerAddBadgeInput = {
  noRememberArmed?: boolean
  layout?: { coding: CodingLayout }
}

/** True when something still tucked into "+" is non-default / armed. */
export function composerAddBadge(i: ComposerAddBadgeInput): boolean {
  if (i.noRememberArmed) return true
  if (i.layout && i.layout.coding !== DEFAULT_MODE_LAYOUT.coding) return true
  return false
}
