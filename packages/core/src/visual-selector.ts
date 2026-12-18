// Deliberately exclude attribute queries on form values, arbitrary pseudo
// classes, selector lists, CSS escapes and text predicates.
export function isVisualSelector(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 512 || input.trim() !== input) return false
  const parts = input.replace(/ *> */g, '>').split(/ +|>/)
  if (parts.length > 28 || parts.some(p => !p)) return false
  const suffix = /(?:[.#][\p{L}_-][\p{L}\p{N}_-]{0,79}|\[data-testid=(?:"[\w-]{1,80}"|'[\w-]{1,80}'|[a-zA-Z_][\w-]{0,79})\]|:nth-of-type\([1-9]\d{0,4}\))/uy
  for (const part of parts) {
    let pos = /^[a-zA-Z][\w-]{0,63}/.exec(part)?.[0].length ?? 0
    while (pos < part.length) {
      suffix.lastIndex = pos
      if (!suffix.test(part)) return false
      pos = suffix.lastIndex
    }
  }
  return true
}
