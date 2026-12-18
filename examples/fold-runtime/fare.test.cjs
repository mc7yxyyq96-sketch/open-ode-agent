const test = require('node:test')
const assert = require('node:assert/strict')
const { price } = require('./app.js')

test('单程每人 120 元', () => {
  assert.equal(price(1), 120)
  assert.equal(price(2), 240)
  assert.equal(price(6), 720)
})

test('人数必须是 1 至 6 的整数', () => {
  for (const n of [0, -1, 7, 1.5, '2', NaN]) assert.throws(() => price(n), RangeError)
})

test('往返按两程合计九折，切回单程不受影响', () => {
  assert.equal(price(1, true), 216)
  assert.equal(price(2, true), 432)
  assert.equal(price(6, true), 1296)
  assert.equal(price(2, false), 240)
  assert.throws(() => price(7, true), RangeError)
})
