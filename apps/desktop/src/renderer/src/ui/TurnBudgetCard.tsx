// INV-6c: the turn reached its per-turn budget — it waits (before its next model call) until you say continue or stop.
import type { AgentClient, TurnBudgetItem } from '@ode/client'
import { Hourglass, Loader2, OctagonX, Play, Square, Wallet } from 'lucide-react'
import { useState } from 'react'
import { t } from '../i18n'
import { serverError } from '../lib/core-text'
import { fmtYuan } from '../lib/spend-limit'
import './turn-budget.css'

export function TurnBudgetCard({ item, client, sessionId, onOpenUsage }: { item: TurnBudgetItem; client?: AgentClient; sessionId?: string; onOpenUsage?: () => void }) {
  const [sending, setSending] = useState<'continue' | 'stop'>()
  const [error, setError] = useState<string>()
  const vars = { spent: fmtYuan(item.spentCny), budget: fmtYuan(item.budgetCny) }
  const answer = async (a: 'continue' | 'stop') => {
    if (!client || !sessionId) return
    setSending(a)
    try {
      await client.answerTurnBudget(sessionId, a)
      setError(undefined)
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setSending(undefined)
    }
  }
  if (item.action !== 'paused')
    return (
      <div className={`loop-note spend-note tb-note ${item.action}`} role="status" data-testid="turn-budget-note">
        {item.action === 'stopped' ? <OctagonX size={12} /> : <Wallet size={12} />}
        <span>
          {item.action === 'continued'
            ? t('Went on past the per-turn budget: {spent} so far · asks again after another {budget}', vars)
            : item.action === 'stopped'
              ? t('Stopped at the per-turn budget: this turn spent {spent} (budget {budget})', vars)
              : t('Paused at the per-turn budget ({spent} of {budget}); the turn ended before you answered', vars)}
        </span>
      </div>
    )
  return (
    <div className="loop-card spend-card tb-card" role="alertdialog" aria-label={t('Per-turn budget reached')} data-testid="turn-budget-card">
      <div className="retry-icon">
        <Hourglass size={15} />
      </div>
      <div className="retry-body">
        <div className="retry-title">{t('Per-turn budget reached — paused')}</div>
        <div className="retry-msg wrap">
          {t('This turn has spent {spent}, past your {budget} per-turn budget. It waits before its next model call: nothing more is spent until you answer.', vars)}{' '}
          {item.continued > 0 && <span className="faint">{t('(continued {n}× already)', { n: item.continued })}</span>}
        </div>
        <div className="tb-actions">
          <button type="button" className="btn primary xs" data-testid="turn-budget-continue" disabled={!!sending} onClick={() => void answer('continue')}>
            {sending === 'continue' ? <Loader2 size={12} className="spin" /> : <Play size={12} />} {t('Continue (up to another {budget})', vars)}
          </button>
          <button type="button" className="btn xs" data-testid="turn-budget-stop" disabled={!!sending} onClick={() => void answer('stop')}>
            {sending === 'stop' ? <Loader2 size={12} className="spin" /> : <Square size={12} />} {t('Stop here')}
          </button>
          {onOpenUsage && (
            <button type="button" className="link" onClick={onOpenUsage}>
              {t('Change the budget')}
            </button>
          )}
        </div>
        {error && <div className="ud-error">{error}</div>}
      </div>
    </div>
  )
}
