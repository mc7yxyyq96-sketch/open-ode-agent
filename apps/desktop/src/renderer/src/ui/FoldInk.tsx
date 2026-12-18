import { t } from '../i18n'

/** The same paper plane travels from the send control to the margin of a sent message. */
export function PaperPlane() {
  return (
    <svg className="ink-plane" viewBox="0 0 48 42" aria-hidden="true">
      <path fill="var(--wing-shadow)" d="M13 23 44 4 19 36Z" />
      <path fill="var(--wing-back)" d="m19 36 5-10 5 3Z" />
      <path fill="var(--wing-top)" d="M2 16Q1 15 3 14.5L45 3 13 23Z" />
      <path fill="var(--wing)" d="M17 25 45 3 35 36Q34.5 37 33 36Z" />
      <path fill="none" stroke="white" strokeOpacity=".55" strokeWidth=".9" d="m17 25 27-21" />
    </svg>
  )
}

export function TurnMark({ author }: { author: 'user' | 'assistant' }) {
  return (
    <span className="ink-mark" role="img" aria-label={author === 'user' ? t('You') : 'Open Ode'}>
      {author === 'user' ? <PaperPlane /> : (
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <g transform="rotate(-9 16 16)">
            <rect fill="var(--wing-shadow)" x="3" y="6" width="24" height="23" rx="3.5" transform="rotate(-9 16 16)" />
            <path fill="var(--wing-top)" d="M8 3H26Q29 3 29 6V19L20 27H8Q5 27 5 24V6Q5 3 8 3Z" />
            <path fill="var(--wing)" d="M29 18 20 27V21Q20 18 23 18Z" />
            <path stroke="#302540" strokeWidth="2.6" strokeLinecap="round" d="M13.5 12v3m6-3v3" />
          </g>
        </svg>
      )}
    </span>
  )
}
