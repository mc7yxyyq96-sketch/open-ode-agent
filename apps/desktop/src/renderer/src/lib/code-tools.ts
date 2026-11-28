import { t, tn } from '../i18n'
import { diagCounts } from './core-text'
import { baseName } from './paths'

/** BL-071: short outcomes for the CodeOutline / CodeSymbol / CodeImpact / CodeCalls (BL-071b) tool cards, read from the tool output. */
export function codeToolOutcome(name: string, output: string): string | undefined {
  if (name === 'CodeOutline') {
    const m = /, (\d+) declarations?\./.exec(output)
    return m ? tn(+m[1]!, '{n} declaration', '{n} declarations') : /no declarations/.test(output) ? t('no declarations') : undefined
  }
  if (name === 'CodeSymbol') {
    const m = /^(\d+) declarations? of/.exec(output)
    if (!m) return /^No declaration/.test(output) ? t('not found') : undefined
    if (m[1] !== '1') return tn(+m[1]!, '{n} match', '{n} matches')
    const loc = /^(\S+):(\d+(?:-\d+)?) · /m.exec(output)
    return loc ? `${baseName(loc[1]!)}:${loc[2]}` : tn(1, '{n} match', '{n} matches')
  }
  if (name === 'CodeImpact') {
    const m = /: (\d+) files? and (\d+) tests? depend/.exec(output)
    if (m) return `${tn(+m[1]!, '{n} file', '{n} files')} · ${tn(+m[2]!, '{n} test', '{n} tests')}`
    return /^Nothing in the repo depends/.test(output) ? t('no dependents') : undefined
  }
  if (name === 'CodeCalls') {
    const parts: string[] = []
    const c = /^Callers of .*?: (\d+) call sites? in (\d+) places?/m.exec(output)
    if (c) parts.push(`${tn(+c[1]!, '{n} call', '{n} calls')} · ${tn(+c[2]!, '{n} caller', '{n} callers')}`)
    else if (/^No calls to /m.test(output)) parts.push(t('no callers'))
    const v = /^Passed as a value \((\d+);/m.exec(output)
    if (v) parts.push(t('{n} as value', { n: v[1]! }))
    const p = /^Possible calls \((\d+);/m.exec(output)
    if (p) parts.push(t('{n} possible', { n: p[1]! }))
    const o = /^Overridden in: (.*) — /m.exec(output)
    if (o) { const k = o[1]!.split(', ').length; parts.push(tn(k, '{n} override', '{n} overrides')) }
    const e = /^Calls made by .*?: (\d+) functions? in this repo/m.exec(output)
    if (e) parts.push(t('calls {n}', { n: e[1]! }))
    else if (/calls nothing declared in this repo\./.test(output)) parts.push(t('calls nothing local'))
    if (parts.length) return parts.join(' · ')
    return /^No function, method or class named/.test(output) ? t('not found') : undefined
  }
  // BL-072 language-server tools
  if (name === 'Diagnostics') {
    const m = /^Diagnostics \(.*?\): (\d+) errors?(?:, (\d+) warnings?)? in/.exec(output)
    if (m) return [m[1] !== '0' || !m[2] ? tn(+m[1]!, '{n} error', '{n} errors') : '', m[2] && m[2] !== '0' ? tn(+m[2], '{n} warning', '{n} warnings') : ''].filter(Boolean).join(' · ')
    if (/^No problems in/.test(output)) return t('no problems')
    return / not checked: /.test(output) ? t('no language server') : undefined
  }
  if (name === 'FindReferences') {
    const m = /: (\d+) references? in (\d+) files? \(/.exec(output)
    if (m) return `${tn(+m[1]!, '{n} reference', '{n} references')} · ${tn(+m[2]!, '{n} file', '{n} files')}`
    if (/^No language server/.test(output)) return t('text matches')
    return /^No references/.test(output) ? t('no references') : undefined
  }
  if (name === 'GoToDefinition') {
    const m = /: (\d+) locations? \(/.exec(output)
    if (m) {
      const first = output.split('\n').find((l) => /^\S+:\d+:\d+/.test(l))
      const at = first ? /^(\S+?):(\d+):\d+/.exec(first) : null
      const where = at ? `${baseName(at[1]!)}:${at[2]}` : ''
      return m[1] === '1' ? where || tn(1, '{n} location', '{n} locations') : tn(+m[1]!, '{n} location', '{n} locations')
    }
    if (/^No language server .* from the code index/.test(output)) return t('by name')
    return /: none found by /.test(output) ? t('not found') : undefined
  }
  if (name === 'TypeInfo') {
    if (/^No type information/.test(output)) return t('no type')
    if (/^No language server/.test(output)) return t('declared')
    const line = output.split('\n').slice(1).find((l) => l.trim() && !/^```/.test(l))
    return line ? (line.length > 48 ? `${line.slice(0, 47)}…` : line) : undefined
  }
  // BL-072c: Symbols (a file's tree, or a project-wide search)
  if (name === 'Symbols') {
    if (/^No language server /.test(output)) {
      const n = /^No language server .*? — (\d+) declarations? matching /.exec(output)
      return n ? `${t('code index')} · ${tn(+n[1]!, '{n} result', '{n} results')}` : /no declaration in the code index/.test(output) ? t('not found') : t('code index')
    }
    const tree = /^Symbols in .*?: (\d+) (symbols?|match(?:es)?)\b/.exec(output)
    if (tree) return tree[2]!.startsWith('match') ? tn(+tree[1]!, '{n} match', '{n} matches') : tn(+tree[1]!, '{n} symbol', '{n} symbols')
    const found = /^Symbols matching .*?: (\d+) results? \(.*?\)(?: \(\+(\d+) in libraries)?/.exec(output)
    if (found) return [tn(+found[1]!, '{n} result', '{n} results'), found[2] ? t('+{n} in libraries', { n: found[2] }) : ''].filter(Boolean).join(' · ')
    if (/: no symbols\.$|^No symbols /.test(output)) return t('not found')
    return undefined
  }
  if (name === 'RenameSymbol') {
    const m = /^Renamed .*?: (\d+) edits? in (\d+) files?.*?(?:; also (.*))?$/m.exec(output)
    return m ? [tn(+m[1]!, '{n} edit', '{n} edits'), tn(+m[2]!, '{n} file', '{n} files'), ...(m[3] ? fileOpsLabels(m[3]) : [])].join(' · ') : undefined
  }
  // BL-072d
  if (name === 'MoveFile') {
    const head = output.split('\n')[0] ?? ''
    if (!/^Moved /.test(head)) return undefined
    const up = /; updated (\d+) import edits? in (\d+) files?/.exec(head)
    if (up) return `${tn(+up[1]!, '{n} import updated', '{n} imports updated')} · ${tn(+up[2]!, '{n} file', '{n} files')}`
    if (/; imports not updated/.test(head)) return t('imports not updated')
    if (/; no imports to update/.test(head)) return t('no imports to update')
    return undefined
  }
  return undefined
}

/** the argument line of a code tool card */
export function codeToolArg(name: string, input: any, rel: (p: string) => string): string | undefined {
  // BL-107b(3d): the joining words read in the UI language; symbol names, kinds and paths stay as they are
  const inP = (p: string) => (p ? t(' in {path}', { path: p }) : '')
  const depth = input?.depth ? t(' · depth {n}', { n: input.depth }) : ''
  if (name === 'CodeOutline') return input?.path ? rel(String(input.path)) : ''
  if (name === 'CodeSymbol') return `${input?.name ?? ''}${input?.kind ? ` (${input.kind})` : ''}${inP(input?.path ? rel(String(input.path)) : '')}`
  if (name === 'CodeImpact') {
    const tg = String(input?.target ?? '')
    return `${/[\\/]/.test(tg) ? rel(tg) : tg}${depth}`
  }
  if (name === 'CodeCalls') {
    const dir = (input?.direction && input.direction !== 'callers' ? ` · ${CALL_DIR[input.direction] ? t(CALL_DIR[input.direction]!) : input.direction}` : '') + (typeof input?.include_possible === 'boolean' ? (input.include_possible ? t(' · all possible') : t(' · no possible')) : '')
    return `${input?.name ?? ''}${dir}${depth}${inP(input?.path ? rel(String(input.path)) : '')}`
  }
  if (name === 'Diagnostics') return input?.path ? rel(String(input.path)) : t('files touched in this chat')
  const at = () => `${input?.path ? rel(String(input.path)) : ''}${input?.line ? `:${input.line}` : ''}`
  const sym = () => (input?.symbol ? `${input.symbol}${inP(at())}` : at())
  if (name === 'FindReferences') return sym()
  if (name === 'GoToDefinition') return `${sym()}${input?.target && input.target !== 'definition' ? ` · ${input.target}` : ''}`
  if (name === 'TypeInfo') return sym()
  if (name === 'Symbols') {
    const q = input?.query ? `"${input.query}"` : ''
    const p = input?.path ? rel(String(input.path)) : ''
    const k = input?.kind ? ` (${input.kind})` : ''
    return q ? `${q}${k}${inP(p)}` : `${p}${k}`
  }
  if (name === 'RenameSymbol') return `${input?.symbol ?? ''} → ${input?.new_name ?? ''}${input?.path ? inP(at()) : ''}`
  if (name === 'MoveFile') return `${input?.from ? rel(String(input.from)) : ''} → ${input?.to ? rel(String(input.to)) : ''}`
  return undefined
}
/** BL-072d: "moved 1 file · created 1 file · deleted 1 file" in the UI language */
function fileOpsLabels(s: string): string[] {
  return [...s.matchAll(/(moved|created|deleted) (\d+) files?/g)].map((m) => tn(+m[2]!, `${m[1]} {n} file`, `${m[1]} {n} files`))
}
const CALL_DIR: Record<string, string> = { callees: 'callees', both: 'both' }

/** BL-072b/BL-072e: where core's language-server note starts ("this edit", "this edit and the 2 before it in this step", "the earlier edit in this step") */
const AUTO_DIAG_START = /\n\n\[Diagnostics after (?:this edit|the (?:\d+ )?earlier edits? in this step)/

export interface AutoDiagnosticsPart {
  head: string
  text: string
  /** errors (new + first look) */
  count: number
  /** BL-072e: warnings (only with the "errors and warnings" level) */
  warnings: number
  /** BL-072e: earlier edits of the same step checked together with this one */
  earlier: number
}

/** BL-072b: an edit result with "[Diagnostics after this edit …]" appended → the edit part and the problems part */
export function splitAutoDiagnostics(output: string | undefined): { body: string | undefined; diag?: AutoDiagnosticsPart } {
  if (!output) return { body: output }
  const k = output.search(AUTO_DIAG_START)
  if (k < 0) return { body: output }
  const rest = output.slice(k + 2)
  const nl = rest.indexOf('\n')
  const head = (nl < 0 ? rest : rest.slice(0, nl)).replace(/^\[|\]$/g, '')
  const tail = head.slice(head.lastIndexOf('): ') + 3)
  const sum = (re: RegExp) => [...tail.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0)
  const em = /and the (one|\d+) before it in this step|the (\d+ )?earlier edits? in this step/.exec(head)
  const earlier = !em ? 0 : em[1] ? (em[1] === 'one' ? 1 : Number(em[1])) : em[2] ? Number(em[2]) : 1
  return {
    body: output.slice(0, k),
    diag: { head, text: nl < 0 ? '' : rest.slice(nl + 1), count: sum(/(\d+) (?:new )?errors?\b/g), warnings: sum(/(\d+) (?:new )?warnings?\b/g), earlier },
  }
}

/** the pill for an edit card whose result carries diagnostics, e.g. "1 new error" or "1 new error, 2 new warnings" */
export function autoDiagnosticsOutcome(head: string): string {
  const got = head.slice(head.lastIndexOf('): ') + 3).replace(/ \(\d+ more (?:was|were) already there before\)$/, '').trim()
  return /\d+ (?:new )?(?:errors?|warnings?)\b/.test(got) ? diagCounts(got) : t('errors')
}
