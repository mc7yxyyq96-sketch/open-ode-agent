import type { ShellChange } from '@ode/core'
import { KeyRound, SquareTerminal } from 'lucide-react'
import { t, tn } from '../i18n'

/** INV-2d: what a rewind changes (or changed) in the agent shell: its folder and variables; secret values are never shown */
export function ShellChangeList(props: { change: ShellChange }) {
  const { change } = props
  const dir = (d: string) => d || t('(project folder)')
  return (
    <ul className="rw-shell" data-rw-shell>
      {change.cwd && (
        <li>
          <SquareTerminal size={12} /> {t('Working directory')} <code>{dir(change.cwd.from)}</code> → <code>{dir(change.cwd.to)}</code>
        </li>
      )}
      {change.env.map((e) => (
        <li key={e.name} data-secret={e.secret ? '' : undefined}>
          {e.secret ? <KeyRound size={12} /> : <SquareTerminal size={12} />} <code>{e.name}</code>{' '}
          {e.lost ? (
            <span className="rw-warn">{t('secret value not kept, cannot be put back')}</span>
          ) : e.secret ? (
            <span className="rw-kept">{t('secret (value hidden)')}</span>
          ) : e.to === undefined ? (
            <>
              <code>{e.from}</code> → <span className="rw-kept">{t('unset')}</span>
            </>
          ) : (
            <>
              {e.from === undefined ? <span className="rw-kept">{t('unset')}</span> : <code>{e.from}</code>} → <code>{e.to}</code>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

/** one line for the chat notice: `终端：回到 sub · 2 个变量` */
export function shellLine(c: ShellChange): string {
  const parts = [...(c.cwd ? [t('back in {dir}', { dir: c.cwd.to || t('(project folder)') })] : []), ...(c.env.length ? [tn(c.env.length, '{n} variable', '{n} variables')] : [])]
  return t('Agent shell: {what}', { what: parts.join(t(', ')) })
}
