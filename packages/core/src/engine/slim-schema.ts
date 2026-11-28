// BL-309: the tool definitions are the biggest fixed part of every request (26 tools ≈ 6,270 tokens
// vs 682 for the system prompt). z.toJSONSchema writes a lot of keywords no model needs; the tool
// runner validates the real input with zod anyway, so the copy that goes to the model drops them:
//   - `additionalProperties: false` on every object
//   - the safe-integer bounds zod adds to every `.int()` (`maximum: 9007199254740991`)
//   - `minLength: 1` / `minItems: 1` (the description says what is required)
//   - `exclusiveMinimum: 0` on integers becomes `minimum: 1`
// Everything else (types, enums, required, descriptions, real limits) stays exactly as it was.

const SAFE_MAX = Number.MAX_SAFE_INTEGER

/** a copy of a JSON schema without the keywords that only cost tokens */
export function slimSchema<T>(node: T): T {
  if (Array.isArray(node)) return node.map((x) => slimSchema(x)) as T
  if (!node || typeof node !== 'object') return node
  const src = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const isInt = src.type === 'integer'
  for (const [k, v] of Object.entries(src)) {
    if (k === 'additionalProperties' && v === false) continue
    if (k === 'maximum' && v === SAFE_MAX) continue
    if (k === 'minimum' && v === -SAFE_MAX) continue
    if ((k === 'minLength' || k === 'minItems') && v === 1) continue
    if (k === 'exclusiveMinimum' && v === 0 && isInt) {
      if (src.minimum === undefined) out.minimum = 1
      continue
    }
    // property maps hold user keys (could be named like a keyword): recurse into the values only
    out[k] = k === 'properties' && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, slimSchema(pv)])) : slimSchema(v)
  }
  return out as T
}
