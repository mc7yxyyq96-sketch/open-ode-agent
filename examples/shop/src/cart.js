import { discountFor } from './codes.js'
import { TAX_RATE } from './tax.js'

export function subtotal(items) {
  return items.reduce((sum, it) => sum + it.priceCents * it.qty, 0)
}

/** Total in cents: subtotal, minus the discount, plus tax on the discounted amount. */
export function total(items, code) {
  const sub = subtotal(items)
  const discounted = Math.round(sub * (1 - discountFor(code)))
  return discounted + Math.round(discounted * TAX_RATE)
}
