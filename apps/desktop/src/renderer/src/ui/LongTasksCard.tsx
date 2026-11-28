import type { AgentClient } from '@ode/client'
import type { LongTasksBody, LongTasksView } from '@ode/server'
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { longTaskChoiceLabel } from '../lib/long-tasks'

/** SA-03 / SA-04: Usage → Long tasks. Long commands move to the background (chats 60 s, bots 10 s), wake, bot resume. */
export function LongTasksCard({ client }: { client: AgentClient }) {
  const [data, setData] = useState<LongTasksView>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    client.longTasks().then(setData, (e: Error) => setError(e.message))
  }, [client])
  async function save(patch: LongTasksBody) {
    setSaving(true)
    try {
      setData(await client.setLongTasks(patch))
      setError(undefined)
    } catch (e: any) {
      setError(e?.message ?? String(e))
    } finally {
      setSaving(false)
    }
  }
  const picks = (label: string, choices: number[], cur: number, key: 'chatMs' | 'botMs') => (
    <div className="sl-picks" role="radiogroup" aria-label={label} data-testid={`long-tasks-${key}`}>
      {choices.map((n) => (
        <button key={n} type="button" role="radio" aria-checked={cur === n} className={`btn sm ${cur === n ? 'primary' : ''}`} disabled={saving} onClick={() => void save({ [key]: n })}>
          {longTaskChoiceLabel(n)}
        </button>
      ))}
    </div>
  )
  const toggle = (label: string, on: boolean, key: 'wake' | 'resumeAfterRestart', note: string) => (
    <div className="hl-auto" data-testid={`long-tasks-${key}`}>
      <div className="hl-auto-main">
        <div className="hl-auto-title">{label}</div>
        <div className="faint xsmall">{note}</div>
      </div>
      <button type="button" className={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={label} disabled={saving} onClick={() => void save({ [key]: !on })}>
        <span className="knob" />
      </button>
    </div>
  )
  return (
    <section className="ud-card sl-card" aria-label={t('Long tasks')} data-testid="long-tasks-card">
      <div className="ud-card-head">
        <span className="ud-card-title">{t('Long tasks')}</span>
        {saving && <Loader2 size={12} className="spin" />}
      </div>
      {!data && !error && (
        <div className="faint xsmall">
          <Loader2 size={12} className="spin" /> {t('Loading…')}
        </div>
      )}
      {data && (
        <>
          <div className="faint xsmall">{t('A command still running after this long moves to the background instead of being stopped.')}</div>
          <div className="faint xsmall">{t('Chats')}</div>
          {picks(t('Chats'), data.chatChoices, data.chatMs, 'chatMs')}
          <div className="faint xsmall">{t('Bots and channels')}</div>
          {picks(t('Bots and channels'), data.botChoices, data.botMs, 'botMs')}
          {toggle(t('Continue when a background command ends'), data.wake, 'wake', data.wake ? t('An idle chat checks the result and carries on — at most 3 times in a row.') : t('The result waits for your next message.'))}
          {toggle(t('Bots pick up a message cut off by a restart'), data.resumeAfterRestart, 'resumeAfterRestart', data.resumeAfterRestart ? t('After Ode Agent restarts, the bot continues it and checks first whether outside actions already happened.') : t('Off: the message is marked as interrupted.'))}
        </>
      )}
      {error && <div className="ud-error">{error}</div>}
    </section>
  )
}
