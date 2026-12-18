import { Crosshair, X } from 'lucide-react'
import { useLocale } from '../i18n/react'
import type { LiveMark } from '../lib/live-mark'
import './live-mark.css'

export function LiveMarkBar({ mark, disabled, open, clear }: {
  mark: LiveMark; disabled: boolean; open?: () => void; clear(): void
}) {
  const zh = useLocale().locale === 'zh-CN'
  return <div className="lm-bar" data-testid="live-mark">
    <button type="button" onClick={open} disabled={!open} title={mark.entry + ' · ' + mark.selector}>
      <Crosshair size={14} aria-hidden />
      <bdi>{mark.entry}{mark.selector && ' · ' + mark.selector}</bdi>
      <span>{mark.width} × {mark.height}</span>
    </button>
    <button type="button" disabled={disabled} onClick={clear}
      aria-label={zh ? '移除控件定位' : 'Remove element reference'}><X size={14} /></button>
  </div>
}
