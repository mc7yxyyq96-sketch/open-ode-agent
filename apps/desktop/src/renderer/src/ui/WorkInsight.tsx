import type { SplitTaskState } from '@ode/core'
import { useState } from 'react'
import { ArrowRight, ChevronDown, GitCompareArrows, ShieldCheck } from 'lucide-react'
import { useLocale } from '../i18n/react'
import { maskText } from '../lib/mask'
import { waveLabel } from '../lib/split-waves'
import { calculationLabel, workPath } from '../lib/work-team'
import './work-insight.css'

type Insight = NonNullable<SplitTaskState['insight']>
const digest = (value: unknown) => typeof value === 'string' && /^[\da-f]{64}$/.test(value)
const amount = (value: unknown) => typeof value === 'number' ? Number.isFinite(value)
  : typeof value === 'string' && /^-?\d{1,48}(?:\.\d{1,12})?$/.test(value) && maskText(value) === value

// Hydrated calls may be partial. Never interpret missing rows as zeros, or
// infer verification from the state of a different worker.
function valid(value: unknown): value is Insight {
  const row = value as Insight | undefined
  return !!row && !!workPath(row.path) && digest(row.digest) && digest(row.beforeDigest) &&
    !!waveLabel(row.groupBy) && !!waveLabel(row.metric) && typeof row.verified === 'boolean' &&
    Array.isArray(row.rows) && row.rows.length > 0 && row.rows.length <= 40 &&
    row.rows.every(r => r && typeof r.key === 'string' && !!waveLabel(r.key) &&
      (r.before === null ? amount(r.after) && r.delta === null : r.after === null ? amount(r.before) && r.delta === null
        : amount(r.before) && amount(r.after) && amount(r.delta))) &&
    new Set(row.rows.map(r => r.key)).size === row.rows.length
}

export function Comparison({ value, running, inCanvas }: { value: unknown; running: boolean; inCanvas?: boolean }) {
  const zh = useLocale().locale === 'zh-CN'
  const [onlyChanges, filter] = useState(false)
  if (!valid(value)) return null
  const { path, groupBy, metric, verified, rows } = value
  const differences = rows.filter(r => r.delta === null || Number(r.delta) !== 0)
  const changed = differences.length
  const canFilter = inCanvas && changed > 0 && changed !== rows.length
  const peak = Math.max(...rows.map(r => Math.abs(Number(r.delta))))
  const heading = changed ? zh ? changed + ' 组变化' : changed + ' changed' : zh ? '与基线一致' : 'No changes'
  const state = verified && !changed ? zh ? '已比对' : 'Compared'
    : verified ? zh ? '已复算' : 'Verified' : running ? zh ? '复算中' : 'Checking' : zh ? '未核实' : 'Unverified'
  const name = [workPath(path), waveLabel(value.sheet)].filter(Boolean).join(' · ')
  const label = metric === 'count(*)' ? zh ? '记录数' : 'Row count' : calculationLabel(metric, zh, undefined, true).title
  const status = (row: Insight['rows'][number]) => row.before === null ? 'new' : row.after === null ? 'gone'
    : Number(row.delta) < 0 ? 'down' : Number(row.delta) > 0 ? 'up' : 'flat'
  return <details className="wi-panel" data-testid={inCanvas ? 'fi-insight' : 'work-insight'} data-verified={verified} open={!!changed}>
    <summary>
      <GitCompareArrows size={16} aria-hidden /><strong>{inCanvas ? zh ? '复算依据' : 'Recalculation' : heading}</strong>
      <bdi>{label}</bdi>
      <span role="status">{verified && <ShieldCheck size={14} aria-hidden />}{state}</span><ChevronDown size={14} aria-hidden />
    </summary>
    {inCanvas && <div className="wi-proof" data-testid="fi-insight-proof">
      <div className="wi-path"><bdi>{name}</bdi><span>SHA-256</span></div>
      <div className="wi-hashes">
        <div>{zh ? '已确认基线' : 'Approved baseline'}<code title={value.beforeDigest}>{value.beforeDigest.slice(0, 12)}</code></div>
        <ArrowRight size={16} aria-hidden />
        <div>{zh ? '本次原表' : 'Current input'}<code title={value.digest}>{value.digest.slice(0, 12)}</code></div>
      </div>
      <div className="wi-checks">
        <span>{zh ? '共 ' + rows.length + ' 组' : rows.length + ' groups'} · {heading}</span>
        {canFilter && <button type="button" data-testid="fi-insight-filter" aria-pressed={onlyChanges}
          onClick={() => filter(v => !v)}>{zh ? '只看变化' : 'Changes only'}</button>}
      </div>
    </div>}
    <div className="wi-grid" role="region" tabIndex={0} aria-label={name + ' · ' + label}>
      <table>
        <thead><tr><th scope="col"><bdi>{waveLabel(groupBy)}</bdi></th>
          <th scope="col">{zh ? '基线' : 'Baseline'}</th><th scope="col">{zh ? '本次' : 'Current'}</th>
          <th scope="col" className="wi-bar" aria-hidden /><th scope="col">{zh ? '变化' : 'Change'}</th>
        </tr></thead>
        <tbody>{(canFilter && onlyChanges ? differences : rows).map(row => {
          const direction = status(row)
          const change = direction === 'new' ? zh ? '新增' : 'Added' : direction === 'gone' ? zh ? '缺失' : 'Missing'
            : (direction === 'up' ? '+' : '') + row.delta
          return <tr key={row.key} data-direction={direction}>
            <th scope="row"><bdi>{maskText(row.key)}</bdi></th>
            <td>{row.before ?? '—'}</td>
            <td>{row.after ?? '—'}</td>
            <td className="wi-bar" aria-hidden>{row.delta !== null && <div>
              {Number(row.delta) !== 0 && <i style={{ width: (Math.abs(Number(row.delta)) / peak * 50) + '%' }} />}
            </div>}</td>
            <td>{change}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {!inCanvas && <div className="wi-foot"><bdi title={name}>{name}</bdi>
      <span title={'SHA-256\n' + value.beforeDigest + '\n' + value.digest}>{value.beforeDigest.slice(0, 7)} → {value.digest.slice(0, 7)}</span>
    </div>}
  </details>
}
