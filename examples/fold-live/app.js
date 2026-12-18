'use strict'

function price(count) {
  if (!Number.isInteger(count) || count < 1 || count > 6) throw new RangeError('每次限订 1 至 6 人')
  return 120 * count
}

if (typeof module !== 'undefined') module.exports = { price }

if (typeof document !== 'undefined') {
  const byId = id => document.getElementById(id)
  let count = 1

  function render() {
    byId('total').textContent = '¥' + price(count)
    byId('count').textContent = String(count)
    byId('minus').disabled = count === 1
    byId('plus').disabled = count === 6
  }

  byId('minus').onclick = () => { count--; render() }
  byId('plus').onclick = () => { count++; render() }
  byId('book').onclick = () => {
    byId('paid').textContent = byId('total').textContent
    byId('details').textContent = byId('fare').textContent + ' · ' + count + ' 人'
    byId('ticket').showModal()
  }
  byId('close').onclick = () => byId('ticket').close()
  render()
}
