import type { AgentClient, RewindNoticeInfo } from '@ode/client'
import type { UndoRewindResponse } from '@ode/server'
import { History, Loader2, Redo2, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'
import { relPath } from '../lib/rewind'
import { ShellChangeList, shellLine } from './ShellChange'

/** INV-2a 「时光倒流」: the line a rewind leaves in the chat, with "Undo rewind" while its restore point is there; INV-2c: "Redo" once undone. */
export function RewindNotice(props: { info: RewindNoticeInfo; client?: AgentClient; sessionId?: string; cwd?: string; busy: boolean; onDone?(r: UndoRewindResponse): void }) {
  const { info, client, sessionId, cwd, busy, onDone } = props
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string>()
  const prompt = info.prompt.length > 60 ? `${info.prompt.slice(0, 59)}…` : info.prompt
  const files = info.code ? tn(info.restored, '{n} file restored', '{n} files restored') : t('files kept as they are')
  const list = (ps: string[]) => ps.map((p) => relPath(p, cwd)).join('\n')
  async function undo(id = info.undo) {
    if (!client || !sessionId || id === undefined || working) return
    setWorking(true)
    setError(undefined)
    try {
      onDone?.(await client.undoRewind(sessionId, id))
    } catch (e: any) {
      setError(serverError(String(e?.message ?? e)))
    }
    setWorking(false)
  }
  return (
    <div className="notice rewind-notice" data-rewind-notice data-undone={info.undone ? '' : undefined}>
      <History size={12} />
      <span>
        {info.step && info.conversation
          ? t('Rewound to before step “{label}” ({n} of {total})', { label: info.step.label, n: info.step.position, total: info.step.total })
          : info.step
          ? t('Code rewound to before step “{label}” ({n} of {total})', { label: info.step.label, n: info.step.position, total: info.step.total })
          : info.conversation
            ? t('Rewound to before “{prompt}”', { prompt })
            : t('Code rewound to before “{prompt}”', { prompt })}{' '}
        · {files}
        {info.kept.length > 0 && (
          <span className="rwn-kept" title={list(info.kept)}>
            {' · '}
            {tn(info.kept.length, '{n} file you changed was kept', '{n} files you changed were kept')}
          </span>
        )}
        {!info.conversation && <> · {t('conversation kept')}</>}
        {info.shell && <ShellNote change={info.shell} />}
        {info.undone && (
          <span className="rwn-undone">
            {' · '}
            {t('Rewind undone')} · {tn(info.undone.restored, '{n} file put back', '{n} files put back')}
            {info.undone.kept.length > 0 && (
              <span title={list(info.undone.kept)}> · {tn(info.undone.kept.length, '{n} file changed since was left as it is', '{n} files changed since were left as they are')}</span>
            )}
            {info.undone.chat === 'restored' && <> · {t('conversation restored')}</>}
            {info.undone.shell && <ShellNote change={info.undone.shell} />}
            {info.undone.chat === 'changed' && <span className="rwn-kept"> · {t('the conversation moved on since, so it was not restored')}</span>}
          </span>
        )}
        {info.redone && <span className="rwn-undone"> · {t('Rewind redone')}</span>}
      </span>
      {info.undo !== undefined && client && (
        <button className="btn xs ghost" data-undo-rewind onClick={() => void undo()} disabled={busy || working} title={busy ? t('Stop the running turn first') : t('Put the files back the way they were just before this rewind. Files changed since are left as they are.')}>
          {working ? <Loader2 size={11} className="spin" /> : <Undo2 size={11} />} {t('Undo rewind')}
        </button>
      )}
      {info.redo !== undefined && client && (
        <button className="btn xs ghost" data-redo-rewind onClick={() => void undo(info.redo)} disabled={busy || working} title={busy ? t('Stop the running turn first') : t('Do the rewind again: files (and the conversation, if it was cut) go back to how the rewind left them.')}>
          {working ? <Loader2 size={11} className="spin" /> : <Redo2 size={11} />} {t('Redo rewind')}
        </button>
      )}
      {error && <span className="rwn-error">{error}</span>}
    </div>
  )
}

/** INV-2d: `· 终端：回到 sub · 2 个变量`, with the full list on hover */
function ShellNote(props: { change: NonNullable<RewindNoticeInfo['shell']> }) {
  return (
    <span className="rwn-shell" data-rwn-shell>
      {' · '}
      {shellLine(props.change)}
      <span className="rwn-shell-pop">
        <ShellChangeList change={props.change} />
      </span>
    </span>
  )
}
