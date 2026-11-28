import type { AgentClient } from '@ode/client'
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n'

type View = { maxSteps: number; choices: number[]; subagentParallel?: number; subagentChoices?: number[] }

/** Usage → 步数上限. 不限 / 100 / 300 / 1000 for chats. BL-277a: sub-agents at once. */
export function StepLimitCard({ client }: { client: AgentClient }) {
  const [data, setData] = useState<View>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    client.stepLimit().then(setData, (e: Error) => setError(e.message))
  }, [client])
  async function save(patch: { maxSteps?: number; subagentParallel?: number }) {
    setSaving(true)
    try {
      setData(await client.setStepLimit(patch))
      setError(undefined)
    } catch (e: any) {
      setError(e?.message ?? String(e))
    } finally {
      setSaving(false)
    }
  }
  const label = (n: number) => (n === 0 ? t('No step cap') : String(n))
  return (
    <section className="ud-card sl-card" aria-label={t('Step limit')} data-testid="step-limit-card">
      <div className="ud-card-head">
        <span className="ud-card-title">{t('Step limit')}</span>
        {saving && <Loader2 size={12} className="spin" />}
      </div>
      {!data && !error && (
        <div className="faint xsmall">
          <Loader2 size={12} className="spin" /> {t('Loading…')}
        </div>
      )}
      {data && (
        <>
          <div className="faint xsmall">{t('One chat turn stops after this many model steps. The default is no step cap.')}</div>
          <div className="sl-picks" role="radiogroup" aria-label={t('Step limit')}>
            {data.choices.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={data.maxSteps === n} className={`btn sm ${data.maxSteps === n ? 'primary' : ''}`} disabled={saving} onClick={() => void save({ maxSteps: n })}>
                {label(n)}
              </button>
            ))}
          </div>
          {data.subagentChoices && (
            <>
              <div className="faint xsmall">{t('Sub-agents at once')}</div>
              <div className="faint xsmall">{t('How many sub-agents may run at the same time. Automatic: read-only ones without a limit, ones that change files 3 at a time.')}</div>
              <div className="sl-picks" role="radiogroup" aria-label={t('Sub-agents at once')} data-testid="subagent-parallel">
                {data.subagentChoices.map((n) => (
                  <button key={n} type="button" role="radio" data-n={n} aria-checked={(data.subagentParallel ?? 0) === n} className={`btn sm ${(data.subagentParallel ?? 0) === n ? 'primary' : ''}`} disabled={saving} onClick={() => void save({ subagentParallel: n })}>
                    {n === 0 ? t('Automatic') : String(n)}
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {error && <div className="ud-error">{error}</div>}
    </section>
  )
}
