import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, ModelCheckResponse } from '@ode/server'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { Spinner } from './Tool'
import './connection-model-check.css'

function CheckResult({ title, status }: { title: string; status: ModelCheckResponse['text'] }) {
  const label = {
    ok: t('Passed'), mismatch: t('Unexpected reply'), truncated: t('Output limit reached'),
    auth: t('Check the key and model access'), rate: t('Rate limited'), timeout: t('Request timed out'),
    error: t('Check the endpoint and protocol'), skipped: t('Not checked'), budget: t('Daily limit reached'),
  }[status]
  return <span data-status={status}>
    {status === 'ok' ? <CircleCheck size={13} /> : status !== 'skipped' && <TriangleAlert size={13} />}
    {title} · {label}
  </span>
}

export function ConnectionModelCheck({ client, conn, busy, dirty, fold, onRunning }: {
  client: AgentClient; conn: ConnectionSummary; busy: boolean; dirty: boolean; fold?: boolean; onRunning?(value: boolean): void
}) {
  const models = conn.models.filter(m => m.enabled)
  const [model, select] = useState(models[0]?.id ?? '')
  const [result, setResult] = useState<ModelCheckResponse | 'failed'>()
  const [running, setRunning] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    onRunning?.(running)
    return () => onRunning?.(false)
  }, [running, onRunning])
  const reason = dirty ? t('Save or reset your changes before checking.')
    : !conn.enabled || conn.key === 'missing' || !models.length ? t('Enable the connection and a model, and supply a key if needed.') : ''
  async function check() {
    if (active.current || busy || reason || !model) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    setResult(undefined)
    try {
      const response = await client.checkConnectionModel(conn.id, model, controller.signal)
      if (!controller.signal.aborted) setResult(response)
    } catch {
      if (!controller.signal.aborted) setResult('failed')
    } finally {
      active.current = null
      setRunning(false)
    }
  }
  const body = <>
    {reason ? <p className="faint xsmall">{reason}</p> : <>
      <p className="faint xsmall">{t('Two short test prompts may incur token charges. No chats or files are sent. No tools run.')}</p>
      <div className="conn-key-row">
        <select className="field mono" aria-label={t('Model to check')} value={model} disabled={running || busy}
          onChange={e => { select(e.target.value); setResult(undefined) }}>
          {models.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
        </select>
        {running ? <button className="btn sm" onClick={() => active.current?.abort()}><Spinner />{t('Cancel')}</button>
          : <button className="btn sm conn-check-run" disabled={busy || !model} onClick={check}>{t('Run check')}</button>}
      </div>
      {result && <div className="conn-check-result xsmall" role="status">
        {result === 'failed' ? t('Could not run the check. Verify the saved connection and try again.') : <>
          <CheckResult title={t('Text reply')} status={result.text} />
          <CheckResult title={t('Tool calls')} status={result.tool} />
          <span className="faint">{result.latencyMs} ms</span>
        </>}
      </div>}
    </>}
  </>
  return fold ? (
    <section className="conn-card conn-capabilities small" aria-busy={running}>
      <h4>{t('Model capability check')}</h4>
      {body}
    </section>
  ) : (
    <details className="conn-capabilities small">
      <summary>{t('Model capability check')}</summary>
      {body}
    </details>
  )
}
