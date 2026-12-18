import type { LiveSource, LiveView, VisualFinding, VisualReport } from '@ode/core'
import { Check, ChevronRight, CircleAlert, Combine, Layers, LockKeyhole, Monitor } from 'lucide-react'
import { sourceKey } from '../lib/live-canvas'
import { maskText } from '../lib/mask'
import { FoldSprite } from './FoldSprite'
import { inspectionLabel, visionDetail, VisionResult } from './VisionResult'
import './live-leaves.css'

export type LiveLeaf = {
  source: LiveSource; title: string; status?: string
  visual?: VisualReport; visualRetest?: boolean
}

export type Thumbnail = Pick<LiveView, 'jpeg' | 'digest' | 'revision' | 'entry'> | { failed: string }
type Tile = Omit<LiveLeaf, 'source'> & { source?: LiveSource; id: string; index?: number }
const colors = ['lilac', 'green', 'blue', 'orange'] as const

// Keep the workspace mounted and one visible group of three authors. The
// candidate is a separate peer so it never replaces the main browser.
export function liveTiles(leaves: LiveLeaf[], source: LiveSource | undefined, zh: boolean) {
  const main: Tile = { id: 'live-main', title: zh ? '工作区' : 'Workspace' }
  const seen = new Set<string>()
  const authors: Tile[] = []
  let candidate: Tile | undefined
  for (const leaf of leaves) {
    const key = sourceKey(leaf.source)
    if (seen.has(key)) continue
    seen.add(key)
    if ('checkId' in leaf.source) {
      if (!candidate || key === sourceKey(source)) candidate = { ...leaf, id: 'live-candidate' }
    } else authors.push({ ...leaf, id: 'live-leaf-' + authors.length, index: authors.length })
  }
  const owner = sourceKey(source)
  const pos = authors.findIndex(a => sourceKey(a.source) === owner)
  const pages = Math.ceil(authors.length / 3)
  const page = pos < 0 ? Math.max(0, pages - 1) : Math.floor(pos / 3)
  const tiles = [main, ...authors.slice(page * 3, page * 3 + 3)]
  if (candidate) tiles.push(candidate)
  const next = pages > 1 ? authors[((page + 1) % pages) * 3]?.source : undefined
  return { tiles, next, page, pages, current: tiles.find(t => sourceKey(t.source) === owner) }
}

export const issueLabels: Record<VisualFinding['code'], [string, string]> = {
  vision: ['模型看图', 'Image review'],
  blank: ['页面空白', 'Blank page'], overflow: ['内容溢出', 'Overflow'], covered: ['控件被遮挡', 'Covered'],
  clipped: ['文字被截断', 'Clipped label'], 'broken-image': ['图片加载失败', 'Broken image'],
  runtime: ['页面报错', 'Runtime error'], missing: ['未找到控件', 'Missing control'], disabled: ['不可操作', 'Disabled'],
  mismatch: ['结果不符', 'Mismatch'], unavailable: ['无法核对', 'Unavailable'],
}

// The engine retains locale-independent diagnostics for logs and workers.
export function visualDetail(issue: VisualFinding, zh: boolean) {
  if (!zh) return maskText(issue.detail)
  const width = /^Page is (\d+) px wider than the viewport\.$/.exec(issue.detail)
  if (width) return '页面超出可视区域 ' + width[1] + ' 像素。'
  if (issue.detail.includes('final paint')) return '页面渲染完成后，结果发生变化。'
  if (issue.detail.includes('Too many elements')) return '当前页面的控件数量超过检查上限。'
  const labels: Record<VisualFinding['code'], string> = {
    blank: '未检测到可见内容。', overflow: '页面宽度超过当前视口。', covered: '控件被其他元素遮挡或位置发生变化。',
    clipped: '部分内容超出控件边界。', 'broken-image': '图片无法解码。', runtime: '运行脚本或加载资源时出错。',
    missing: '控件不可见、无法读取或匹配到多个目标。', disabled: '目标已禁用或不支持点击。',
    mismatch: '页面显示的文字与预期不同。', vision: maskText(issue.detail),
    unavailable: issue.detail.startsWith('Visual check unavailable.') ? '请核对项目文件、启动权限及浏览器。' : visionDetail(issue.detail, zh),
  }
  return Object.hasOwn(labels, issue.code) ? labels[issue.code] : maskText(issue.detail)
}

const verdict = inspectionLabel

function matches(report: VisualReport, view: Thumbnail | undefined) {
  return view && 'jpeg' in view && view.digest === report.digest && view.entry === report.entry
}

export function LiveLeaves({ grid, frames, zh, choose, expanded, gated }: {
  grid: ReturnType<typeof liveTiles>; frames: Record<string, Thumbnail | undefined>
  zh: boolean; choose(s?: LiveSource): void; expanded: boolean; gated?: boolean
}) {
  const { tiles, next, current, page, pages } = grid
  return <div className="ll-strip" data-testid="live-leaves" role="group" data-expanded={expanded}
    aria-label={zh ? '切换独立预览' : 'Switch independent previews'}>
    {tiles.map(tile => {
      const key = sourceKey(tile.source)
      const thumb = frames[key]
      const failed = thumb && 'failed' in thumb
      const currentView = thumb && !failed ? thumb : undefined
      const report = tile.visual
      const result = report && matches(report, currentView) ? report : undefined
      const title = maskText(tile.title)
      const tint = tile.index === undefined ? 'orange' : colors[tile.index % colors.length]
      const state = !expanded ? 'idle' : currentView ? 'live' : failed ? 'unavailable' : gated ? 'approval' : 'opening'
      const detail = state === 'approval' ? zh ? '待确认启动' : 'Awaiting approval'
        : failed ? zh ? '暂不可用' : 'Unavailable' : result ? verdict(result, tile.visualRetest, zh) : ''
      const revision = currentView?.revision === 'working' ? zh ? '工作中' : 'Working copy'
        : currentView?.revision?.slice(0, 8) || currentView?.digest.slice(0, 8)
      return <button type="button" key={key} className="ll-tile" aria-pressed={tile === current}
        data-testid={tile.id} data-state={state} data-digest={currentView?.digest}
        title={[title, detail, revision].filter(Boolean).join(' · ')} aria-label={[title, detail].filter(Boolean).join(' · ')}
        onClick={() => choose(tile.source)}>
        {expanded && <span className="ll-picture">
          {currentView ? <img alt="" draggable={false} src={'data:image/jpeg;base64,' + currentView.jpeg} />
            : failed ? <CircleAlert size={16} /> : gated ? <LockKeyhole size={14} /> : <FoldSprite size={28} active color={tint} />}
          {result && <span className="ll-seal" data-pass={result.passed} aria-hidden>
            {result.passed ? <Check size={12} strokeWidth={3} /> : <CircleAlert size={12} />}
          </span>}
        </span>}
        <span className="ll-caption">
          {!tile.source ? <Monitor size={13} aria-hidden /> : 'checkId' in tile.source ? <Combine size={13} aria-hidden />
            : <FoldSprite size={19} color={tint} active={tile.status === 'running'} />}
          <bdi>{title}</bdi>
        </span>
      </button>
    })}
    {next && <button type="button" data-testid="live-more" className="ll-more" onClick={() => choose(next)}
      aria-label={zh ? '下一组折页' : 'Next group of folds'} title={zh ? '下一组折页' : 'Next group of folds'}>
      <ChevronRight size={15} /><small>{page + 1}/{pages}</small>
    </button>}
  </div>
}

export function ViewOrigin({ tile, view, zh }: { tile: Tile; view: LiveView; zh: boolean }) {
  const { visual, visualRetest } = tile
  const revision = view.revision === 'working' ? zh ? '实时修改' : 'Editing' : view.revision?.slice(0, 8)
  const title = maskText(tile.title)
  const current = visual && matches(visual, view) ? visual : undefined
  return <div className="ll-origin" data-testid="live-origin">
    <div className="ll-identity">
      <Layers size={13} aria-hidden /><bdi title={title}>{title}</bdi>
      {revision && <code>{revision}</code>}
    </div>
    {current ? <details data-testid="live-visual" data-pass={current.passed}>
      <summary>{verdict(current, visualRetest, zh)}</summary>
      <div className="ll-facts">
        {current.screens.map((screen, idx) => <div className="ll-screen" key={idx}>
          <div>
            {screen.issues.length ? <CircleAlert size={13} /> : <Check size={13} />}
            <strong>{screen.width} × {screen.height}</strong>
            <span>{screen.steps} {zh ? '步' : 'steps'}</span>
            {screen.hash && <code title={screen.hash}>{screen.hash.slice(0, 8)}</code>}
          </div>
          {screen.issues.map((issue, i) => <p key={i}>
            <b>{issueLabels[issue.code]?.[zh ? 0 : 1] ?? issue.code}</b>
            {issue.selector && <code>{maskText(issue.selector)}</code>}
            <span>{visualDetail(issue, zh)}</span>
          </p>)}
        </div>)}
        {current.review && <VisionResult result={current.review} zh={zh} />}
      </div>
    </details> : visual ? <small>{zh ? '与验收版本不同' : 'Revision differs'}</small> : null}
  </div>
}
