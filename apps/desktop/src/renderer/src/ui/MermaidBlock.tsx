import { useId, useMemo, useState } from 'react'
import { t } from '../i18n'
import { parseMermaid, type FlowNode } from '../lib/mermaid-svg'
import { CodeBlock, CopyButton } from './Code'

function renderNodeShape(n: FlowNode) {
  const stroke = 'var(--border-strong)'
  const fill = 'var(--surface-2)'
  if (n.shape === 'diamond') {
    const cx = n.x + n.w / 2
    const cy = n.y + n.h / 2
    return <polygon points={`${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`} fill={fill} stroke={stroke} strokeWidth={1.3} />
  }
  if (n.shape === 'circle') {
    return <ellipse cx={n.x + n.w / 2} cy={n.y + n.h / 2} rx={n.w / 2} ry={n.h / 2} fill={fill} stroke={stroke} strokeWidth={1.3} />
  }
  const rx = n.shape === 'stadium' ? n.h / 2 : n.shape === 'round' ? 8 : 5
  return (
    <>
      <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={rx} fill={fill} stroke={stroke} strokeWidth={1.3} />
      {n.shape === 'subroutine' && (
        <>
          <line x1={n.x + 6} y1={n.y} x2={n.x + 6} y2={n.y + n.h} stroke={stroke} strokeWidth={1.1} />
          <line x1={n.x + n.w - 6} y1={n.y} x2={n.x + n.w - 6} y2={n.y + n.h} stroke={stroke} strokeWidth={1.1} />
        </>
      )}
    </>
  )
}

export function MermaidBlock({ code, live }: { code: string; live?: boolean }) {
  const [view, setView] = useState<'diagram' | 'code'>('diagram')
  const markerId = useId().replace(/:/g, '')
  const parsed = useMemo(() => (live ? null : parseMermaid(code)), [code, live])

  if (live || !parsed) return <CodeBlock code={code} lang="mermaid" live={live} />

  const horiz = parsed.kind === 'flowchart' && (parsed.dir === 'LR' || parsed.dir === 'RL')
  return (
    <div className="codeblock mermaid-block" data-testid="mermaid-block">
      <div className="cb-head">
        <span className="cb-lang">Mermaid</span>
        <span className="grow" />
        <div className="seg widget-seg" role="tablist" aria-label={t('Diagram view')}>
          <button type="button" role="tab" aria-selected={view === 'diagram'} className={view === 'diagram' ? 'on' : ''} onClick={() => setView('diagram')}>
            {t('Diagram')}
          </button>
          <button type="button" role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'on' : ''} onClick={() => setView('code')}>
            {t('Code')}
          </button>
        </div>
        <CopyButton text={code} label={t('Copy code')} />
      </div>
      {view === 'code' ? (
        <pre className="cb-body">
          <code>{code}</code>
        </pre>
      ) : (
        <div className="mermaid-stage" data-testid="mermaid-svg-wrap">
          <svg
            viewBox={`0 0 ${parsed.width} ${parsed.height}`}
            width={parsed.width}
            height={parsed.height}
            role="img"
            aria-label={t('Mermaid diagram')}
            style={{ maxWidth: '100%', height: 'auto', display: 'block', margin: '0 auto' }}
          >
            <defs>
              <marker id={`mm-arr-${markerId}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-2)" />
              </marker>
            </defs>
            {parsed.kind === 'flowchart' ? (
              <>
                {parsed.edges.map((e, i) => {
                  const [x1, y1, x2, y2] = e.points
                  const mx = (x1 + x2) / 2
                  const my = (y1 + y2) / 2
                  const d = horiz ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}` : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
                  return (
                    <g key={i}>
                      <path
                        d={d}
                        fill="none"
                        stroke="var(--text-3)"
                        strokeWidth={e.style === 'thick' ? 2.2 : 1.4}
                        strokeDasharray={e.style === 'dotted' ? '4 3' : undefined}
                        markerEnd={e.arrow ? `url(#mm-arr-${markerId})` : undefined}
                      />
                      {e.label && (
                        <g transform={`translate(${mx}, ${my})`}>
                          <rect x={-Math.max(20, e.label.length * 4.2)} y={-10} width={Math.max(40, e.label.length * 8.4)} height={20} rx={4} fill="var(--surface-1)" stroke="var(--border)" />
                          <text x={0} y={4} textAnchor="middle" fill="var(--text-2)" fontSize={11}>
                            {e.label}
                          </text>
                        </g>
                      )}
                    </g>
                  )
                })}
                {parsed.nodes.map((n) => (
                  <g key={n.id} data-node={n.id}>
                    {renderNodeShape(n)}
                    <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 4} textAnchor="middle" fill="var(--text-1)" fontSize={12} fontWeight={500}>
                      {n.label}
                    </text>
                  </g>
                ))}
              </>
            ) : (
              <>
                {parsed.actors.map((a) => (
                  <g key={a.id}>
                    <line x1={a.x} y1={42} x2={a.x} y2={parsed.height - 34} stroke="var(--border-strong)" strokeDasharray="4 4" />
                    <rect x={a.x - 52} y={12} width={104} height={30} rx={6} fill="var(--surface-2)" stroke="var(--border-strong)" />
                    <text x={a.x} y={31} textAnchor="middle" fill="var(--text-1)" fontSize={12} fontWeight={500}>
                      {a.label}
                    </text>
                    <rect x={a.x - 52} y={parsed.height - 34} width={104} height={26} rx={6} fill="var(--surface-2)" stroke="var(--border-strong)" />
                    <text x={a.x} y={parsed.height - 17} textAnchor="middle" fill="var(--text-2)" fontSize={11}>
                      {a.label}
                    </text>
                  </g>
                ))}
                {parsed.notes.map((n, i) => {
                  const x1 = parsed.actors[Math.min(n.fromIdx, n.toIdx)]!.x - 48
                  const x2 = parsed.actors[Math.max(n.fromIdx, n.toIdx)]!.x + 48
                  return (
                    <g key={`n-${i}`}>
                      <rect x={x1} y={n.y - 14} width={x2 - x1} height={26} rx={4} fill="var(--surface-3)" stroke="var(--border-strong)" />
                      <text x={(x1 + x2) / 2} y={n.y + 3} textAnchor="middle" fill="var(--text-2)" fontSize={11}>
                        {n.text}
                      </text>
                    </g>
                  )
                })}
                {parsed.messages.map((m, i) => {
                  const x1 = parsed.actors[m.fromIdx]!.x
                  const x2 = parsed.actors[m.toIdx]!.x
                  if (m.fromIdx === m.toIdx) {
                    return (
                      <g key={i}>
                        <path d={`M ${x1} ${m.y} H ${x1 + 36} V ${m.y + 20} H ${x1 + 2}`} fill="none" stroke="var(--text-2)" strokeDasharray={m.dashed ? '4 3' : undefined} markerEnd={`url(#mm-arr-${markerId})`} />
                        <text x={x1 + 42} y={m.y + 13} fill="var(--text-1)" fontSize={11.5}>
                          {m.text}
                        </text>
                      </g>
                    )
                  }
                  return (
                    <g key={i}>
                      <line x1={x1} y1={m.y} x2={x2} y2={m.y} stroke="var(--text-2)" strokeWidth={1.4} strokeDasharray={m.dashed ? '4 3' : undefined} markerEnd={`url(#mm-arr-${markerId})`} />
                      <text x={(x1 + x2) / 2} y={m.y - 6} textAnchor="middle" fill="var(--text-1)" fontSize={11.5}>
                        {m.text}
                      </text>
                    </g>
                  )
                })}
              </>
            )}
          </svg>
        </div>
      )}
    </div>
  )
}
