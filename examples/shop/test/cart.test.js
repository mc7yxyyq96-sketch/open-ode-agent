import { test } from 'node:test'
import assert from 'node:assert/strict'
import { subtotal, total } from '../src/cart.js'

const items = [
  { sku: 'mug', priceCents: 1200, qty: 2 },
  { sku: 'tee', priceCents: 2500, qty: 1 },
]

test('subtotal sums price × qty', () => {
  assert.equal(subtotal(items), 4900)
})

test('total adds tax', () => {
  assert.equal(total(items), 5292)
})

test('total applies a discount code before tax', () => {
  assert.equal(total(items, 'WELCOME10'), 4763)
})
