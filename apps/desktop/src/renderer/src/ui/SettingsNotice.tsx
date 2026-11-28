import { ArrowRight, Brain, Cpu, GraduationCap, Lightbulb, LightbulbOff, } from 'lucide-react'
import type { SettingsChange } from '@ode/client'
import type { PickerProvider } from '../lib/model-picker'
import { noticeLabel, noticeSegments, type NoticeSegment } from '../lib/settings-notice'
import { MODE_ICON } from './Composer'

/** BL-194: memory = lightbulb (struck when off), lessons = cap — the same marks as the composer chip */
function segIcon(s: NoticeSegment) {
  if (s.field === 'mode') return MODE_ICON[s.mode ?? '']
  if (s.field === 'model') return <Cpu size={13} />
  if (s.field === 'memory') return s.on === false ? <LightbulbOff size={13} /> : <Lightbulb size={13} />
  if (s.field === 'experience') return <GraduationCap size={13} />
  return <Brain size={13} />
}

/** BL-104: transcript row for a mode / model / thinking change (only what changed; old value struck). */
export function SettingsNotice({ change, providers }: { change: SettingsChange; providers: PickerProvider[] }) {
  const segs = noticeSegments(change, providers)
  if (!segs.length) return null
  const label = noticeLabel(segs)
  return (
    <div className="settings-notice" role="note" aria-label={label} title={label}>
      {segs.map((s) => (
        <span key={s.field} className={`sn-seg sn-${s.field} ${s.mode ? `mode-${s.mode}` : ''}${typeof s.on === 'boolean' ? (s.on ? ' sn-on' : ' sn-off') : ''}`} data-field={s.field}>
          <span className="sn-icon" aria-hidden>
            {segIcon(s)}
          </span>
          <span className="sn-key">{s.key}</span>
          {s.from !== undefined && (
            <>
              <s className="sn-from">
                {s.from}
                {s.fromSub && <span className="sn-sub"> · {s.fromSub}</span>}
              </s>
              <ArrowRight size={11} className="sn-arrow" aria-hidden />
            </>
          )}
          <span className="sn-val">
            {s.field === 'model' && <span className={`model-dot ${s.tint ? '' : 'plain'}`} style={s.tint ? { background: s.tint } : undefined} aria-hidden />}
            <span className={s.field === 'model' ? 'mono' : undefined}>{s.value}</span>
            {s.sub && <span className="sn-sub"> · {s.sub}</span>}
          </span>
        </span>
      ))}
    </div>
  )
}
