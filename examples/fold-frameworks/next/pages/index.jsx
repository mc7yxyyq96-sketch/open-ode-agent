import Head from 'next/head'
import { useState } from 'react'

const yuan = fen => '¥' + (fen / 100).toFixed(2)

export default function Bracket() {
  const [count, select] = useState(12)
  const [result, show] = useState(null)
  const [pending, wait] = useState(false)
  const [error, fail] = useState(false)

  async function calculate() {
    show(null)
    fail(false)
    wait(true)
    try {
      const response = await fetch('/api/quote?count=' + count, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (data.count !== count || !Number.isInteger(data.total)) throw new Error()
      show(data)
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }

  return <main lang="zh-CN">
    <Head><title>安装支架 · 展开预览</title></Head>
    <header><strong>折弯工坊</strong><span>02　/　展开预览</span></header>
    <article>
      <figure>
        <figcaption>BR–018　/　REV A</figcaption>
        <svg viewBox="0 0 420 300" role="img" aria-label="安装支架的展开示意，虚线标记为折弯线">
          <g stroke="#944825" fill="#f7eee2" strokeWidth="1.5">
            <rect x="60" y="58" width="300" height="210" rx="4" fill="#e9b898" />
            <path d="M360 135V264Q360 268 356 268H64Q60 268 60 264V135" fill="#fae0c9" />
            <rect x="90" y="87" width="56" height="18" rx="9" />
            <rect x="274" y="87" width="56" height="18" rx="9" />
            {[118,302].map(x => <g key={x}>
              <circle cx={x} cy="168" r="11" /><circle cx={x} cy="235" r="11" />
            </g>)}
          </g>
          <path stroke="#753516" strokeWidth="2" strokeDasharray="7 6" d="M44 135H376" />
          <path stroke="#944825" d="M60 49V20 M360 49V20 M60 32H165 M255 32H360 M56 28l8 8 M356 28l8 8" />
          <text fill="#8d4529" x="210" y="37" textAnchor="middle" fontSize="16">180 mm</text>
          <text fill="#8d4529" x="210" y="208" textAnchor="middle" fontSize="15">SPCC　2.0</text>
        </svg>
        <small>展开示意 · 非加工图</small>
      </figure>
      <section>
        <h1>机柜安装支架</h1>
        <p>冷轧钢板　·　2.0 mm　·　一道折弯</p>
        <h2>批量试算</h2>
        <div className="choices">
          {[12,24,48].map(n =>
            <button key={n} id={'qty' + n} aria-pressed={count === n} disabled={pending}
              onClick={() => { select(n); show(null); fail(false) }}>{n} 件</button>)}
        </div>
        <div className="row">演示加工费<strong id="total" aria-live="polite">{result ? yuan(result.total) : '—'}</strong></div>
        <p role="status">{pending ? '正在获取报价…' : error ? '报价不可用，请确认已连接 FastAPI'
          : result ? '调机 ' + yuan(result.setup) + '　加工 ' + yuan(result.work) : '含调机费和按件加工费'}</p>
        <button id="quote" disabled={pending} onClick={calculate}>计算报价　→</button>
      </section>
    </article>
  </main>
}
