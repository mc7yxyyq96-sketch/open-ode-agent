// About → Data folder. Where Open Ode Agent keeps its settings, saved keys and crash reports, and (after the
// one-time move from the old "@ode/desktop" folder) where the old copy is, kept untouched as a backup.
import { ArchiveRestore, CircleAlert, CircleCheck, FolderOpen, HardDrive } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatBytes, type DataFolderState } from '../../../shared/data-folder'
import { t } from '../i18n'

export function useDataFolder(): DataFolderState | undefined {
  const [s, setS] = useState<DataFolderState>()
  useEffect(() => {
    void window.agent?.dataFolder?.state().then(setS, () => setS(undefined))
  }, [])
  return s
}

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '')

/** What the card says about the old folder, or null when there's nothing to say. */
export function dataFolderNote(s: DataFolderState): { tone: 'ok' | 'warn' | 'muted'; text: string } | null {
  const size = s.files !== undefined && s.bytes !== undefined ? s.files === 1 ? t('1 file, {size}', { size: formatBytes(s.bytes) }) : t('{n} files, {size}', { n: s.files, size: formatBytes(s.bytes) }) : ''
  if (s.status === 'migrated' || s.status === 'moved-before') {
    const base = t('Moved here from the old folder on {date} ({size}).', { date: day(s.movedAt), size })
    return { tone: 'ok', text: s.oldFolder ? `${base} ${t('The old folder was kept as it was, as a backup. Delete it yourself once everything looks right.')}` : base }
  }
  if (s.status === 'failed') return { tone: 'warn', text: t('Couldn’t copy your data to the new “Ode Agent” folder ({error}), so the old folder is still in use. Nothing was deleted; Open Ode Agent tries again next start.', { error: s.error ?? '?' }) }
  if (s.status === 'kept-new' && s.oldFolder) return { tone: 'muted', text: t('An older data folder also exists. It wasn’t merged, so anything in it is still there.') }
  return null
}

export function DataFolderSection() {
  const s = useDataFolder()
  if (!window.agent?.dataFolder || !s) return null
  return <DataFolderCard s={s} />
}

export function DataFolderCard({ s }: { s: DataFolderState }) {
  const note = dataFolderNote(s)
  return (
    <div className="diag df-card" data-testid="df-section" data-status={s.status}>
      <div className="diag-head">
        <span className="sbx-net-icon">
          <HardDrive size={15} />
        </span>
        <div className="sbx-net-text">
          <div className="sbx-net-title">{t('Data folder')}</div>
          <div className="faint xsmall">{t('Settings, saved connection keys, crash reports and window state. Chats and memory live in ~/.ode.')}</div>
        </div>
      </div>
      <div className="df-path" data-testid="df-folder">
        <span className="df-label faint xsmall">{t('In use')}</span>
        <span className="mono small df-dir" title={s.folder}>
          {s.folder}
        </span>
        <button className="btn sm" onClick={() => void window.agent?.dataFolder?.open('current')} data-testid="df-open">
          <FolderOpen size={13} /> {t('Open folder')}
        </button>
      </div>
      {note && (
        <div className={`df-note tone-${note.tone}`} data-testid="df-note">
          <span className="df-note-icon">{note.tone === 'warn' ? <CircleAlert size={14} /> : note.tone === 'ok' ? <CircleCheck size={14} /> : <ArchiveRestore size={14} />}</span>
          <div className="df-note-text">
            <div className="small">{note.text}</div>
            {s.oldFolder && (
              <div className="df-old">
                <span className="df-label faint xsmall">{t('Old folder')}</span>
                <span className="mono xsmall df-dir" title={s.oldFolder}>
                  {s.oldFolder}
                </span>
                <button className="btn sm ghost" onClick={() => void window.agent?.dataFolder?.open('old')} data-testid="df-open-old">
                  <FolderOpen size={13} /> {t('Show old folder')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
