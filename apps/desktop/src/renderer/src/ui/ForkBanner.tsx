import { ArrowUpRight, FolderGit2, GitFork } from 'lucide-react'
import { t } from '../i18n'
import type { ForkOrigin } from '../lib/fork'
import { relTime } from '../lib/dates'

/** the note on top of a forked chat (moved out of App.tsx); INV-2e: a new attempt also says which folder / branch it works in */
export function ForkBanner(props: { origin: ForkOrigin; onOpen(id: string): void }) {
  const { origin } = props
  const a = origin.attempt
  return (
    <div className="fork-banner" role="note" data-fork-banner>
      <span className="fork-ico" aria-hidden>
        <GitFork size={14} />
      </span>
      <span className="fork-text">
        {t('Branched from')}{' '}
        {origin.exists ? (
          <button className="fork-src" onClick={() => props.onOpen(origin.id)} title={t('Open the original session')}>
            {origin.title} <ArrowUpRight size={12} />
          </button>
        ) : (
          <span className="fork-src gone" title={t('The original session was deleted')}>
            {origin.title} {t('(deleted)')}
          </span>
        )}{' '}
        <span className="fork-where">{origin.quote === undefined ? t('after the last answer') : origin.step ? t('before an edit step of “{prompt}”', { prompt: origin.quote }) : origin.first ? t('before the first message “{prompt}”', { prompt: origin.quote }) : t('before “{prompt}”', { prompt: origin.quote })}</span>
        {a && (
          <span className="fork-attempt" data-fork-attempt={a.kind} title={a.folder}>
            {' '}
            · <FolderGit2 size={12} /> {a.kind === 'worktree' ? t('new attempt on branch {branch}', { branch: a.branch ?? '' }) : t('new attempt in a copy')} <code>{a.folder.split(/[\\/]/).slice(-2).join('/')}</code>
          </span>
        )}
      </span>
      <span className="fork-time">{relTime(origin.at)}</span>
    </div>
  )
}
