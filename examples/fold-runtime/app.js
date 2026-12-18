'use strict'

function price(count, round = false) {
  if (!Number.isInteger(count) || count < 1 || count > 6) throw new RangeError('每次限订 1 至 6 人')
  return (round ? 216 : 120) * count
}

if (typeof module !== 'undefined') module.exports = { price }

if (typeof document !== 'undefined') {
  const byId = id => document.getElementById(id)
  let count = 1
  let round = false
  byId('single').onclick = () => { round = false; render() }
  byId('round').onclick = () => { round = true; render() }

  function render() {
    byId('single').setAttribute('aria-pressed', String(!round))
    byId('round').setAttribute('aria-pressed', String(round))
    byId('fare').textContent = round ? '往返票 · 九折 · ¥216 / 人' : '单程票 · ¥120 / 人'
    byId('total').textContent = '¥' + price(count, round)
    byId('count').textContent = String(count)
    byId('minus').disabled = count === 1
    byId('plus').disabled = count === 6
  }

  byId('minus').onclick = () => { count--; render() }
  byId('plus').onclick = () => { count++; render() }
  const connected = document.body.dataset.live === '1'
  if (connected) {
    fetch('/api/line').then(res => res.json()).then(line => {
      document.querySelector('header .brand').lastChild.textContent = line.service
    })
  }
  byId('book').onclick = async () => {
    if (connected) {
      const api = await fetch('/api/quote/' + (round ? 'return' : 'single') + '/' + count)
      byId('paid').textContent = '¥' + (await api.json()).yuan
    } else byId('paid').textContent = '离线预览'
    byId('details').textContent = byId('fare').textContent + ' · ' + count + ' 人'
    byId('ticket').showModal()
  }
  byId('close').onclick = () => byId('ticket').close()
  render()
}
