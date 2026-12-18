import { useId, type CSSProperties } from 'react'
import './fold-worker.css'

export type FoldWorkerTone = 'blue' | 'green' | 'orange' | 'lilac'
export type FoldWorkerPose = 'waiting' | 'thinking' | 'reading' | 'searching' | 'checking' | 'writing' | 'done' | 'failed' | 'paused'

/** All parts share the same drawing space. Local paint servers keep concurrent
 * copies independent, including when a small worker is also in the inspector. */
function Paper({ pose, id }: { pose: FoldWorkerPose; id: string }) {
  const sheet = 'url(#' + id + '-sheet)'
  const fold = 'url(#' + id + '-fold)'
  return <>
    <defs>
      <linearGradient id={id + '-sheet'} x1=".2" y1=".12" x2=".78" y2="1">
        <stop stopColor="var(--fold-ivory)" />
        <stop offset=".72" stopColor="var(--fold-parchment)" />
        <stop offset="1" stopColor="var(--fold-edge)" />
      </linearGradient>
      <linearGradient id={id + '-fold'} x1=".2" y1=".14" x2=".82" y2=".9">
        <stop stopColor="var(--fw-dye)" />
        <stop offset=".45" stopColor="var(--fw-pale)" />
        <stop offset=".61" stopColor="var(--fw-pale)" />
        <stop offset="1" stopColor="var(--fw-dye)" />
      </linearGradient>
    </defs>
    <g className="fw-sheet">
      <g fill={sheet} stroke="var(--fold-ivory)" strokeWidth="1.4">
        <rect x="31" y="23" width="76" height="77" rx="5" fill="var(--fw-dye)" transform="rotate(-13 71 61)" />
        <rect x="32" y="19" width="76" height="78" rx="5" transform="rotate(-6 71 61)" />
        <path d="M40 15H109Q114 15 114 20V62C114 78 93 94 80 94H40Q35 94 35 89V20Q35 15 40 15Z" />
      </g>
      <path d="M52 93Q85 92 85 76T114 54V65Q102 90 80 94Z" fill="var(--fw-dye)" opacity=".23" />
      <path d="M77 94Q89 93 89 80C89 65 112 74 114 61Q114 75 102 85Q92 94 77 94Z" fill={fold} />
      <g className="fw-look">
        <g fill="var(--fold-orange)" opacity=".21">
          <ellipse cx="53" cy="63" rx="5" ry="2.5" />
          <ellipse cx="96" cy="63" rx="5" ry="2.5" />
        </g>
        <g fill="none" stroke="var(--fold-ink)" strokeLinecap="round" className="fw-eyes">
          {pose === 'done' ? <path strokeWidth="4.3" d="M58 55Q64 44 70 55M80 55Q86 44 92 55" />
            : pose === 'paused' ? <path strokeWidth="4.3" d="M58 54Q64 60 70 54M80 54Q86 60 92 54" />
              : <path strokeWidth="6.4" d="M64 47V56M85 47V56" />}
        </g>
      </g>
    </g>
  </>
}

function Folio() {
  return <g transform="rotate(-3 75 100)">
    <path d="M19 81L75 91 131 81 122 113 75 124 28 113Z" fill="var(--fw-rim)" />
    <path d="M21 77L75 89 129 77 120 111 75 121 30 111Z" fill="var(--fw-pale)" />
    <path d="M23 72Q49 70 75 85V118Q55 106 31 107Z" fill="var(--fold-parchment)" />
    <path d="M75 85Q100 70 127 72L119 107Q95 106 75 118Z" fill="var(--fold-ivory)" />
    <path d="M97 98L106 96 103 117 99 114 94 120Z" fill="var(--fold-orange)" />
    <g fill="none" stroke="var(--fw-dye)" strokeWidth="2.7" strokeLinecap="round" opacity=".75">
      <path d="M35 82Q52 82 65 90M37 90Q52 90 65 98M39 98Q48 98 57 102" />
      <path d="M85 90Q100 82 115 82M85 98Q96 92 112 90M85 106L92 103" />
    </g>
    <path className="fw-page" d="M75 85Q95 66 122 66L117 102Q95 101 75 118Z" fill="var(--fw-pale)" />
    <path d="M75 85V118" stroke="var(--fw-rim)" strokeOpacity=".4" strokeWidth="1.5" />
  </g>
}

function Loupe() {
  return <g className="fw-lens" strokeLinecap="round">
    <path d="M102 76L129 107" stroke="var(--fw-rim)" strokeWidth="12" />
    <path d="M110 83L130 106" stroke="var(--fw-dye)" strokeWidth="9" />
    <path d="M112 83L131 104" stroke="var(--fw-pale)" strokeWidth="2.6" />
    <circle cx="89" cy="59" r="24" stroke="var(--fw-rim)" strokeWidth="4.6" fill="var(--fold-blue-light)" fillOpacity=".27" />
    <circle cx="89" cy="59" r="21" stroke="var(--fold-ivory)" strokeWidth="1.6" fill="none" />
    <path d="M73 54Q75 48 81 45" stroke="white" strokeWidth="3.7" fill="none" />
  </g>
}

function Sheet() {
  return <>
    <path d="M27 83H115L126 116Q126 120 122 120H34Q31 120 30 117Z" fill="var(--fw-rim)" />
    <path d="M27 79H115L126 113Q126 117 122 117H34Q31 117 30 114Z" fill="var(--fw-pale)" />
    <path d="M31 79H110L122 114H34Z" fill="var(--fold-ivory)" />
    <path d="M44 89H84M45 96H65" fill="none" stroke="var(--fw-dye)" strokeWidth="3" strokeLinecap="round" opacity=".56" />
  </>
}

function Pen() {
  return <g transform="rotate(-3 75 100)">
    <Sheet />
    <path className="fw-ink" pathLength="1" d="M46 106Q52 99 54 105T63 104T72 105T81 104L88 104" fill="none" stroke="var(--fw-rim)" strokeWidth="2.8" strokeLinecap="round" />
    <g className="fw-pen">
      <path d="M88 104L94 86 104 94Z" fill="var(--fold-orange-light)" />
      <path d="M88 104L90 97 94 100Z" fill="var(--fold-ink)" />
      <path d="M94 86L127 37 139 46 104 94Z" fill="#c47c49" />
      <path d="M94 86L127 37 134 42 99 90Z" fill="#ffc777" />
      <path d="M127 37L130 33Q132 30 135 32L141 37Q144 39 142 42L139 46Z" fill="#e89491" />
      <path d="M125 39L137 48" stroke="#cfcedf" strokeWidth="5" />
    </g>
  </g>
}

function Stamp() {
  return <g transform="rotate(-4 75 100)">
    <Sheet />
    <path d="M46 104H71" stroke="var(--fw-dye)" strokeWidth="3" opacity=".56" strokeLinecap="round" />
    <g className="fw-seal" stroke="#438971" fill="none">
      <circle cx="99" cy="101" r="10.5" strokeWidth="2" />
      <path d="M94 101L98 105 105 97" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </g>
    <g className="fw-stamp">
      <path d="M95 88C96 79 88 80 88 72C88 59 110 59 110 72C110 80 102 79 103 88Z" fill="var(--fw-rim)" />
      <path d="M92 71Q93 66 99 66" fill="none" stroke="var(--fw-pale)" strokeWidth="2.6" strokeLinecap="round" />
      <rect x="82" y="91" width="34" height="8" rx="2" fill="var(--fw-rim)" />
      <rect x="81" y="85" width="36" height="10" rx="4" fill="var(--fw-dye)" stroke="var(--fold-ivory)" strokeWidth="1.5" />
    </g>
  </g>
}

function Note() {
  return <g className="fw-envelope">
    <rect x="40" y="76" width="72" height="44" rx="5" fill="var(--fw-dye)" />
    <path d="M42 78L76 100 110 78V116H42Z" fill="var(--fw-pale)" />
    <path d="M42 117L70 94H82L110 117Z" fill="var(--fold-parchment)" />
    <path d="M42 78L72 101Q76 104 80 101L110 78Z" fill="var(--fold-ivory)" />
    <circle cx="76" cy="99" r="11" fill="#448b76" />
    <path d="M71 99L75 103 82 95" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </g>
}

function Prop({ pose }: { pose: FoldWorkerPose }) {
  switch (pose) {
    case 'reading': return <Folio />
    case 'searching': return <Loupe />
    case 'checking': return <Stamp />
    case 'writing': return <Pen />
    case 'done': return <Note />
    case 'waiting': return <g transform="translate(108 88) rotate(9)">
      <g className="fw-glass" stroke="var(--fw-rim)" strokeLinecap="round">
        <path d="M-12-17C-12-6-7-4-2 0C-7 4-12 6-12 17H12C12 6 7 4 2 0C7-4 12-6 12-17Z" fill="var(--fold-ivory)" strokeWidth="2.8" />
        <path d="M-14-17H14M-14 17H14" strokeWidth="5" />
        <path d="M-8-10H8L0-2ZM-9 14Q0 2 9 14Z" fill="var(--fw-dye)" stroke="none" />
      </g>
    </g>
    case 'thinking': return <g className="fw-idea" fill="var(--fw-rim)">
      <path d="M102 37Q98 37 98 32V15Q98 10 103 10H135Q140 10 140 15V32Q140 37 135 37H118L108 45V37Z" fill="var(--fw-pale)" stroke="var(--fw-dye)" strokeWidth="1.4" />
      <circle cx="109" cy="24" r="3" /><circle cx="119" cy="24" r="3" /><circle cx="129" cy="24" r="3" />
    </g>
    case 'paused': return <g>
      <circle cx="108" cy="87" r="18" fill="var(--fw-rim)" stroke="var(--fold-ivory)" strokeWidth="2" />
      <path d="M103 80V94M113 80V94" stroke="var(--fold-ivory)" strokeWidth="5" strokeLinecap="round" />
    </g>
    case 'failed': return <g transform="rotate(9 111 86)">
      <path d="M95 73Q95 69 99 69H121L130 78V101Q130 105 126 105H99Q95 105 95 101Z" fill="#c26852" stroke="var(--fold-ivory)" strokeWidth="2" />
      <path d="M121 69V78H130" fill="var(--fold-orange-light)" />
      <path d="M112 78V88M112 96V96.2" stroke="var(--fold-ivory)" strokeWidth="5" strokeLinecap="round" />
    </g>
  }
}

export function FoldWorker({ tone, pose, index }: { tone: FoldWorkerTone; pose: FoldWorkerPose; index: number }) {
  const id = useId()
  const style = {
    '--fw-dye': 'var(--fold-' + tone + ')',
    '--fw-pale': 'var(--fold-' + tone + '-light)',
    '--fw-delay': -0.57 * index + 's',
  } as CSSProperties
  return <svg viewBox="0 0 150 130" className="fold-worker" style={style} aria-hidden="true" focusable="false" data-pose={pose} data-tone={tone}>
    <Paper pose={pose} id={id} />
    <g className="fw-prop" key={pose}><Prop pose={pose} /></g>
  </svg>
}
