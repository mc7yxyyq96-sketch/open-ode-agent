// Discount codes, as a percentage off the subtotal.
export const DISCOUNT_CODES = {
  WELCOME10: 10,
  HALFOFF: 50,
  STAFF: 100,
}

export function discountFor(code) {
  if (!code) return 0
  const pct = DISCOUNT_CODES[code.toUpperCase()]
  if (pct === undefined) throw new Error(`unknown discount code: ${code}`)
  return pct
}
