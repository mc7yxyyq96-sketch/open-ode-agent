const choices = [...document.querySelectorAll('.choices button')]
const quote = document.getElementById('quote')
const total = document.getElementById('total')
const detail = document.getElementById('detail')
const yuan = fen => '¥' + (fen / 100).toFixed(2)

let count = 12
for (const choice of choices) {
  choice.onclick = () => {
    count = Number(choice.id.slice(3))
    for (const button of choices) button.setAttribute('aria-pressed', String(button === choice))
    total.textContent = '—'
    detail.textContent = '含调机费和按件加工费'
  }
}

quote.onclick = async () => {
  for (const button of [...choices, quote]) button.disabled = true
  total.textContent = '—'
  detail.textContent = '正在获取报价…'
  try {
    const response = await fetch('/api/quote?count=' + count, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (data.count !== count || !Number.isInteger(data.total)) throw new Error()
    total.textContent = yuan(data.total)
    detail.textContent = '调机 ' + yuan(data.setup) + '　加工 ' + yuan(data.work)
  } catch {
    detail.textContent = '报价不可用，请确认已连接 FastAPI'
  } finally {
    for (const button of [...choices, quote]) button.disabled = false
  }
}
