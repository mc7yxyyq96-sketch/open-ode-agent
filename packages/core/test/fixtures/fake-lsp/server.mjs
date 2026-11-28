// A tiny fake language server for tests (stdio, Content-Length framing).
// Diagnostics: lines containing "ERROR: msg" / "WARN: msg". References/rename: whole-word matches outside `//` comments
// in every .ts file under the root. FAKE_LSP_MODE=crash exits at once; =silent never publishes; =docchanges uses documentChanges;
// =slowload loads the "project" 400 ms after the first open: until then references/rename only see the asked file
// and diagnostics are held back (like typescript-language-server); =dedupe never re-publishes an unchanged result.
// BL-072d: workspace/willRenameFiles rewrites relative `from './x'` imports of moved .ts files (=nomove: not supported);
// rename =fileops also moves the asked file to <newName>.ts, creates <newName>.md and deletes obsolete.ts if there;
// =fileops-dir renames the asked file's folder, =fileops-exists moves it onto cart.ts. FAKE_LSP_LOG: notifications logged.
const last = new Map()
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const mode = process.env.FAKE_LSP_MODE ?? ''
if (mode === 'crash') { process.stderr.write('fake-lsp: boom\n'); process.exit(3) }
let root = process.cwd()
let loaded = mode !== 'slowload'
const docs = new Map()
let buf = Buffer.alloc(0)
const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m })); process.stdout.write(`Content-Length: ${b.length}\r\n\r\n`); process.stdout.write(b) }
const textOf = (file) => docs.get(file)?.text ?? fs.readFileSync(file, 'utf8')
const word = (c) => !!c && /[A-Za-z0-9_$]/.test(c)
function files(dir = root) {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else if (/\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
function occurrences(name, only) {
  const out = []
  for (const f of loaded ? files() : [only]) {
    textOf(f).split('\n').forEach((line, ln) => {
      const code = line.split('//')[0]
      for (let i = code.indexOf(name); i >= 0; i = code.indexOf(name, i + 1))
        if (!word(code[i - 1]) && !word(code[i + name.length])) out.push({ uri: pathToFileURL(f).href, range: { start: { line: ln, character: i }, end: { line: ln, character: i + name.length } } })
    })
  }
  return out
}
function wordAt(file, pos) {
  const line = textOf(file).split('\n')[pos.line] ?? ''
  let a = pos.character, b = pos.character
  while (a > 0 && word(line[a - 1])) a--
  while (b < line.length && word(line[b])) b++
  return { name: line.slice(a, b), range: { start: { line: pos.line, character: a }, end: { line: pos.line, character: b } } }
}
// definition: the line declaring the word (function/const/let/class/interface/type NAME); =links answers with LocationLinks
function declarations(name) {
  const out = []
  const re = new RegExp(`\\b(?:function|const|let|class|interface|type)\\s+${name}\\b`)
  for (const f of files()) textOf(f).split('\n').forEach((line, ln) => {
    const m = re.exec(line.split('//')[0])
    if (m) { const c = line.indexOf(name, m.index); out.push({ uri: pathToFileURL(f).href, range: { start: { line: ln, character: c }, end: { line: ln, character: c + name.length } }, text: line }) }
  })
  return out
}
// documentSymbol: declarations (function/const/let/class/interface/type NAME) and members of class/interface bodies
// (`name(` = method, `name:` = property), ranges by brace counting; =flatsymbols answers with SymbolInformation[]
const KIND = { function: 12, const: 14, let: 13, class: 5, interface: 11, type: 11 }
function symbolsOf(file) {
  const lines = textOf(file).split('\n')
  const roots = []
  const stack = []
  let depth = 0
  lines.forEach((raw, ln) => {
    const line = raw.split('//')[0]
    const top = stack[stack.length - 1]
    const decl = /^\s*(?:export\s+)?(function|const|let|class|interface|type)\s+([A-Za-z_$][\w$]*)(.*)$/.exec(line)
    const member = !decl && top && (top.kind === 5 || top.kind === 11) && /^\s+([A-Za-z_$][\w$]*)\s*(\(|\??:)/.exec(line)
    let sym
    if (decl) sym = { name: decl[2], kind: KIND[decl[1]], detail: decl[1] === 'function' ? (/\(.*?\)/.exec(decl[3]) ?? [''])[0] : undefined }
    else if (member) sym = { name: member[1], kind: member[2] === '(' ? 6 : 7 }
    const opens = (line.match(/\{/g) ?? []).length
    const closes = (line.match(/\}/g) ?? []).length
    if (sym) {
      const c = raw.indexOf(sym.name)
      Object.assign(sym, { range: { start: { line: ln, character: 0 }, end: { line: ln, character: raw.length } }, selectionRange: { start: { line: ln, character: c }, end: { line: ln, character: c + sym.name.length } }, children: [] })
      ;(top ? top.children : roots).push(sym)
    }
    depth += opens - closes
    if (sym && opens > closes) { sym.depth = depth; stack.push(sym) }
    while (stack.length && depth < stack[stack.length - 1].depth) {
      const done = stack.pop()
      done.range.end = { line: ln, character: raw.length }
    }
  })
  const clean = (xs) => xs.map(({ depth, ...x }) => ({ ...x, children: clean(x.children) }))
  return clean(roots)
}
function flatSymbols(file, list = symbolsOf(file), container) {
  const uri = pathToFileURL(file).href
  return list.flatMap((s) => [{ name: s.name, kind: s.kind, location: { uri, range: s.range }, ...(container ? { containerName: container } : {}) }, ...flatSymbols(file, s.children, s.name)])
}
function publish(file) {
  if (mode === 'silent') return
  const d = docs.get(file)
  const diagnostics = []
  d.text.split('\n').forEach((line, ln) => {
    const m = /(ERROR|WARN|HINT): (.*)$/.exec(line)
    if (m) diagnostics.push({ range: { start: { line: ln, character: m.index }, end: { line: ln, character: line.length } }, severity: m[1] === 'ERROR' ? 1 : m[1] === 'WARN' ? 2 : 4, code: 1234, source: 'fake', message: m[2] })
  })
  const key = JSON.stringify(diagnostics.map((x) => [x.message, x.range.start]))
  if (mode === 'dedupe' && last.get(file) === key) return
  last.set(file, key)
  if (!loaded) { setTimeout(() => { loaded = true; for (const f of docs.keys()) publish(f) }, 400); return }
  setTimeout(() => send({ method: 'textDocument/publishDiagnostics', params: { uri: pathToFileURL(file).href, version: d.version, diagnostics } }), 20)
}
// BL-072d: the import edits a move needs (old and new places of every moved file, then fix relative specifiers)
function willRename(moves) {
  const map = new Map()
  for (const mv of moves) {
    const from = fileURLToPath(mv.oldUri)
    const to = fileURLToPath(mv.newUri)
    if (fs.existsSync(from) && fs.statSync(from).isDirectory()) for (const f of files(from)) map.set(f, path.join(to, path.relative(from, f)))
    else map.set(from, to)
  }
  const changes = {}
  for (const f of files()) {
    const here = path.dirname(map.get(f) ?? f)
    textOf(f).split('\n').forEach((line, ln) => {
      const m = /from\s+['"](\.{1,2}\/[^'"]+)['"]/.exec(line)
      if (!m) return
      const target = path.resolve(path.dirname(f), m[1]) + '.ts'
      if (!map.has(target) && !map.has(f)) return
      let spec = path.relative(here, (map.get(target) ?? target).replace(/\.ts$/, '')).split(path.sep).join('/')
      if (!spec.startsWith('.')) spec = './' + spec
      if (spec === m[1]) return
      const c = line.indexOf(m[1], m.index)
      ;(changes[pathToFileURL(f).href] ??= []).push({ range: { start: { line: ln, character: c }, end: { line: ln, character: c + m[1].length } }, newText: spec })
    })
  }
  return Object.keys(changes).length ? { changes } : null
}
function handle(m) {
  if (process.env.FAKE_LSP_LOG && m.id === undefined && m.method) fs.appendFileSync(process.env.FAKE_LSP_LOG, `${m.method} ${JSON.stringify(m.params?.files ?? m.params?.textDocument?.uri ?? '')}\n`)
  const p = m.params ?? {}
  switch (m.method) {
    case 'initialize':
      root = process.env.FAKE_LSP_ROOT || (p.rootUri ? fileURLToPath(p.rootUri) : root)
      return send({ id: m.id, result: { capabilities: { documentSymbolProvider: true, workspaceSymbolProvider: mode !== 'noworkspace', textDocumentSync: 1, referencesProvider: true, renameProvider: { prepareProvider: true }, definitionProvider: true, typeDefinitionProvider: true, hoverProvider: true, ...(mode === 'nomove' ? {} : { workspace: { fileOperations: { willRename: { filters: [{ pattern: { glob: '**/*' } }] }, didRename: { filters: [{ pattern: { glob: '**/*' } }] } } } }) }, serverInfo: { name: 'fake-lsp' } } })
    case 'initialized':
      return send({ id: 'cfg-1', method: 'workspace/configuration', params: { items: [{ section: 'fake' }] } })
    case 'textDocument/didOpen': {
      const f = fileURLToPath(p.textDocument.uri)
      docs.set(f, { text: p.textDocument.text, version: p.textDocument.version })
      return publish(f)
    }
    case 'textDocument/didChange': {
      const f = fileURLToPath(p.textDocument.uri)
      docs.set(f, { text: p.contentChanges.at(-1).text, version: p.textDocument.version })
      return publish(f)
    }
    case 'textDocument/references': {
      const { name } = wordAt(fileURLToPath(p.textDocument.uri), p.position)
      return send({ id: m.id, result: name ? occurrences(name, fileURLToPath(p.textDocument.uri)) : [] })
    }
    case 'textDocument/prepareRename': {
      const w = wordAt(fileURLToPath(p.textDocument.uri), p.position)
      if (!w.name || /^\d/.test(w.name)) return send({ id: m.id, error: { code: -32602, message: 'You cannot rename this element.' } })
      return send({ id: m.id, result: w.range })
    }
    case 'textDocument/rename': {
      const { name } = wordAt(fileURLToPath(p.textDocument.uri), p.position)
      const byUri = {}
      for (const o of occurrences(name, fileURLToPath(p.textDocument.uri))) (byUri[o.uri] ??= []).push({ range: o.range, newText: p.newName })
      const asked = fileURLToPath(p.textDocument.uri)
      const dc = Object.entries(byUri).map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits }))
      const at = (f) => pathToFileURL(path.join(path.dirname(asked), f)).href
      if (mode === 'docchanges') return send({ id: m.id, result: { documentChanges: [...dc, { kind: 'mystery' }] } })
      if (mode === 'fileops') return send({ id: m.id, result: { documentChanges: [...dc, { kind: 'rename', oldUri: p.textDocument.uri, newUri: at(`${p.newName}.ts`) }, { kind: 'create', uri: at(`${p.newName}.md`) }, { kind: 'delete', uri: at('obsolete.ts'), options: { ignoreIfNotExists: true } }] } })
      if (mode === 'fileops-dir') return send({ id: m.id, result: { documentChanges: [...dc, { kind: 'rename', oldUri: pathToFileURL(path.dirname(asked)).href, newUri: pathToFileURL(path.dirname(asked) + '2').href }] } })
      if (mode === 'fileops-exists') return send({ id: m.id, result: { documentChanges: [...dc, { kind: 'rename', oldUri: p.textDocument.uri, newUri: at('cart.ts') }] } })
      return send({ id: m.id, result: { changes: byUri } })
    }
    case 'textDocument/definition':
    case 'textDocument/typeDefinition': {
      let { name } = wordAt(fileURLToPath(p.textDocument.uri), p.position)
      // typeDefinition: the type annotation after "NAME:" on the declaring line
      if (m.method === 'textDocument/typeDefinition') {
        const d = declarations(name)[0]
        const t = d && new RegExp(`${name}\\s*:\\s*([A-Za-z_$][\\w$]*)`).exec(d.text)
        name = t ? t[1] : ''
      }
      const locs = name ? declarations(name).map(({ uri, range }) => ({ uri, range })) : []
      if (mode === 'links') return send({ id: m.id, result: locs.map((l) => ({ targetUri: l.uri, targetRange: { start: { line: l.range.start.line, character: 0 }, end: l.range.end }, targetSelectionRange: l.range })) })
      return send({ id: m.id, result: locs.length === 1 ? locs[0] : locs })
    }
    case 'textDocument/hover': {
      const { name } = wordAt(fileURLToPath(p.textDocument.uri), p.position)
      const d = name && declarations(name)[0]
      if (!d) return send({ id: m.id, result: null })
      return send({ id: m.id, result: { contents: { kind: 'markdown', value: '```typescript\n' + d.text.replace(/\s*\{\s*$/, '').trim() + '\n```\nDeclared in the fake project.' } } })
    }
    case 'textDocument/documentSymbol': {
      const f = fileURLToPath(p.textDocument.uri)
      return send({ id: m.id, result: mode === 'flatsymbols' ? flatSymbols(f) : symbolsOf(f) })
    }
    case 'workspace/symbol': {
      if (mode === 'noworkspace') return send({ id: m.id, error: { code: -32601, message: 'Unhandled method workspace/symbol' } })
      // like tsserver: no project until a file is open
      if (mode === 'needopen' && !docs.size) return send({ id: m.id, error: { code: -32603, message: 'No Project.' } })
      const q = String(p.query ?? '').toLowerCase()
      const all = (loaded ? files() : [...docs.keys()]).flatMap((f) => flatSymbols(f))
      if (process.env.FAKE_LSP_LIBRARY) all.push({ name: q || 'lib', kind: 12, location: { uri: pathToFileURL(process.env.FAKE_LSP_LIBRARY).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } })
      return send({ id: m.id, result: all.filter((x) => x.name.toLowerCase().includes(q)) })
    }
    case 'workspace/willRenameFiles':
      return send({ id: m.id, result: willRename(p.files ?? []) })
    case 'shutdown':
      return send({ id: m.id, result: null })
    case 'exit':
      return process.exit(0)
    default:
      if (m.id !== undefined && m.method) send({ id: m.id, result: null })
  }
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    const end = buf.indexOf('\r\n\r\n')
    if (end < 0) return
    const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())[1])
    if (buf.length < end + 4 + len) return
    const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString())
    buf = buf.subarray(end + 4 + len)
    handle(msg)
  }
})
