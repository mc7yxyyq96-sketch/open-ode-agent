// BL-110: the Ode Agent mark (speech bubble with an "O" ring cut out) for the sidebar, the rail, the welcome hero and About.
// Geometry lives in shared/brand-mark.ts so the app icons use the same shape.
import { useId } from 'react'
import { MARK_PATH, MARK_VIEWBOX } from '../../../shared/brand-mark'

/**
 * `tone="brand"` paints the brand gradient (the theme's --brand-a → --brand-b); `tone="solid"` uses currentColor,
 * for marks that sit on a coloured tile. The ring is a hole, so the background shows through on any theme.
 */
export function OdeMark({ size = 18, tone = 'brand', className }: { size?: number; tone?: 'brand' | 'solid'; className?: string }) {
  const id = `ode-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <svg className={className} viewBox={MARK_VIEWBOX} width={size} height={size} aria-hidden focusable="false" data-mark="ode-agent">
      {tone === 'brand' && (
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--brand-a)" />
            <stop offset="1" stopColor="var(--brand-b)" />
          </linearGradient>
        </defs>
      )}
      <path d={MARK_PATH} fill={tone === 'brand' ? `url(#${id})` : 'currentColor'} fillRule="evenodd" />
    </svg>
  )
}
