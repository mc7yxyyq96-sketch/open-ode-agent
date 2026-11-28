// BL-355b: helpers for the outbound draft-preview card (pure; unit-tested).
// Keep this UI-side: do not import runtime values from @ode/core (that pulls Node into the renderer).
import type { OutboundDraft } from '@ode/core'
import { t } from '../i18n'
import { permReason } from './transcript-text'

/** mirror of core outboundDraftHeadlineKey (clean-room copy for the renderer) */
export function outboundDraftHeadlineKey(d: Pick<OutboundDraft, 'kind' | 'target'>): string {
  if (d.kind === 'mail') return d.target ? 'This will be sent to {target}' : 'This will send an e-mail'
  if (d.kind === 'push') return d.target ? 'This will push code to {target}' : 'This will push code to a remote'
  if (d.kind === 'web') return d.target ? 'This will send data to {target}' : 'This will send data to a web service'
  if (d.kind === 'publish') return 'This will publish a package or image'
  if (d.kind === 'remote') return d.target ? 'This will run on or copy to {target}' : 'This will reach another machine'
  if (d.kind === 'cloud') return 'This will change GitHub, a cluster or a cloud account'
  if (d.kind === 'mcp') return d.target ? 'This will send through {target}' : 'This MCP tool sends, posts, pays or deletes'
  return 'Review this outbound action'
}

export function draftHeadline(d: Pick<OutboundDraft, 'kind' | 'target'>): string {
  const key = outboundDraftHeadlineKey(d)
  return d.target ? t(key, { target: d.target }) : t(key)
}

export function draftWhyLine(d: Pick<OutboundDraft, 'why'>): string {
  return permReason(`dangerous command: ${d.why}`)
}

export function draftHasPreview(d: OutboundDraft | undefined | null): d is OutboundDraft {
  return !!d && typeof d.body === 'string' && typeof d.tool === 'string' && typeof d.why === 'string'
}

/** text put in the composer when the user chooses Edit (so they can tell the agent to revise) */
export function draftEditPrompt(d: OutboundDraft): string {
  const bits = [draftHeadline(d)]
  if (d.subject) bits.push(`${t('Subject')}: ${d.subject}`)
  if (d.target) bits.push(`${t('To')}: ${d.target}`)
  bits.push(d.body)
  bits.push(t('Please revise this draft before sending.'))
  return bits.join('\n')
}

/** deny message returned to the model when the user clicks Edit in composer */
export const DRAFT_EDIT_DENY =
  'The user wants to edit this draft before it goes out. Do not send it unchanged — show an updated draft and ask again.'
