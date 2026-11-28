/**
 * Run several async generators at once and interleave what they yield. Each item says which
 * generator it came from; a generator's return value arrives as `{ i, done: true, value }`.
 */
export async function* mergeGenerators<Y, R>(
  gens: AsyncGenerator<Y, R>[],
): AsyncGenerator<{ i: number; done: false; event: Y } | { i: number; done: true; value: R }> {
  const step = (i: number) => gens[i].next().then((r) => ({ i, r }))
  const pending = new Map<number, Promise<{ i: number; r: IteratorResult<Y, R> }>>(gens.map((_, i) => [i, step(i)]))
  try {
    while (pending.size) {
      const { i, r } = await Promise.race(pending.values())
      if (r.done) {
        pending.delete(i)
        yield { i, done: true, value: r.value }
      } else {
        pending.set(i, step(i))
        yield { i, done: false, event: r.value }
      }
    }
  } finally {
    // the consumer stopped early: close whatever is still running
    for (const i of pending.keys()) void gens[i].return(undefined as R).catch(() => {})
  }
}
