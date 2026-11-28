/**
 * A Map that never grows past `max` entries (BL-340a, audit: process-wide caches must be bounded).
 * Reading or writing a key makes it the newest; when a new key would exceed the cap, the oldest key goes.
 */
export class BoundedMap<K, V> extends Map<K, V> {
  constructor(readonly max: number) {
    super()
    if (!Number.isInteger(max) || max < 1) throw new RangeError('BoundedMap max must be a positive integer')
  }
  override get(key: K): V | undefined {
    if (!super.has(key)) return undefined
    const v = super.get(key) as V
    super.delete(key)
    super.set(key, v)
    return v
  }
  override set(key: K, value: V): this {
    if (super.has(key)) super.delete(key)
    super.set(key, value)
    while (this.size > this.max) {
      const oldest = this.keys().next()
      if (oldest.done) break
      super.delete(oldest.value)
    }
    return this
  }
}
