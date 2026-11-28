// BL-355b: draft-preview card for gated outbound sends (mail / push / post / MCP…)
import type { OutboundDraft } from '@ode/core'
import { Mail } from 'lucide-react'
import { t as tr } from '../i18n'
import { draftHeadline, draftWhyLine } from '../lib/outbound-draft'

export function OutboundDraftBody({ draft }: { draft: OutboundDraft }) {
  return (
    <div className="outbound-draft" data-testid="outbound-draft">
      <div className="outbound-draft-head">
        <Mail size={15} className="outbound-draft-icon" aria-hidden />
        <span className="outbound-draft-title">{draftHeadline(draft)}</span>
        <span className="draft-tag">{tr('Draft')}</span>
      </div>
      <div className="outbound-draft-meta faint xsmall">
        <span>{tr('Tool: {tool}', { tool: draft.tool })}</span>
        <span aria-hidden>·</span>
        <span>{draftWhyLine(draft)}</span>
      </div>
      {draft.target && (
        <div className="outbound-draft-row" data-testid="outbound-draft-to">
          <span className="outbound-draft-label">{tr('To')}</span>
          <span className="outbound-draft-value">{draft.target}</span>
        </div>
      )}
      {draft.subject && (
        <div className="outbound-draft-row" data-testid="outbound-draft-subject">
          <span className="outbound-draft-label">{tr('Subject')}</span>
          <span className="outbound-draft-value">{draft.subject}</span>
        </div>
      )}
      <pre className="outbound-draft-body" data-testid="outbound-draft-body">
        {draft.body}
      </pre>
      <div className="faint xsmall outbound-draft-note">{tr('Review before it goes out. Send runs the action once; Cancel denies it; Edit puts the draft in the composer so you can tell the agent to change it.')}</div>
    </div>
  )
}
