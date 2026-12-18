import { useId } from 'react'

type Tint = 'lilac' | 'blue' | 'green' | 'orange'

/** Each sheet owns its paint servers, including when the same helper appears in two views. */
export function FoldSprite({ color = 'lilac', active = false, size = 120 }: { color?: Tint; active?: boolean; size?: number }) {
  const id = useId()
  const paint = (name: string) => `url(#${id}-${name})`
  return (
    <svg viewBox="0 0 180 180" className={`fold-sprite tint-${color}${active ? ' busy' : ''}`} width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id={id + '-paper'} x2=".85" y2=".95">
          <stop stopColor="var(--fold-ivory)" />
          <stop offset=".78" stopColor="var(--fold-parchment)" />
          <stop offset="1" stopColor="var(--fold-edge)" />
        </linearGradient>
        <linearGradient id={id + '-curl'} x1=".33" y1=".23" x2=".77" y2=".73">
          <stop stopColor="var(--tint)" />
          <stop offset=".48" stopColor="var(--tint-light)" />
          <stop offset=".72" stopColor="var(--tint-light)" />
          <stop offset="1" stopColor="var(--tint)" />
        </linearGradient>
      </defs>
      <rect x="26" y="38" width="117" height="117" rx="6" fill={paint('curl')} stroke="var(--fold-ivory)" transform="rotate(-18 89 100)" />
      <rect x="27" y="30" width="122" height="121" rx="6" fill={paint('paper')} stroke="var(--fold-ivory)" transform="rotate(-8 89 100)" />
      <g transform="rotate(2 90 90)">
        <path d="M38 22Q32 22 32 28V144Q32 150 38 150H109C128 149 158 119 158 100V28Q158 22 152 22Z" fill={paint('paper')} stroke="var(--fold-ivory)" strokeWidth="1.5" />
        <path d="M71 147Q110 145 112 119T156 87L157 102Q148 137 108 150Z" fill="var(--tint)" opacity=".24" />
        <path d="M104 150Q121 148 120 126C119 101 154 121 158 96Q158 116 141 134Q124 150 104 150Z" fill={paint('curl')} />
        <g className="fold-eyes" fill="var(--fold-ink)">
          <rect x="70" y="70" width="9" height="24" rx="4.5" />
          <rect x="102" y="70" width="9" height="24" rx="4.5" />
        </g>
      </g>
    </svg>
  )
}
