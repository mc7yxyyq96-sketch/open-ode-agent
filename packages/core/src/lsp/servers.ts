/** BL-072: which language server handles a file, and where its binary is. */
import fs from 'node:fs'
import path from 'node:path'

export interface LspServerSpec {
  /** stable id, also the env override suffix: ODE_LSP_<ID>="command args…" */
  id: string
  /** shown in tool output */
  name: string
  /** file extensions (lower case, with the dot) */
  extensions: string[]
  /** candidate commands, first found wins */
  commands: Array<{ command: string; args: string[] }>
  /** how to get it, for the "no language server" message */
  install: string
  /** what to run instead when it is missing (diagnostics fallback) */
  fallback?: string
  initializationOptions?: unknown
  /**
   * BL-072e: how long auto-diagnostics waits for this server after an edit: `first` when none of the files was open
   * yet (the server may still be loading the project), `next` afterwards. Default 15 s / 5 s.
   */
  diagnosticsWaitMs?: { first: number; next: number }
}

export const LSP_SERVERS: LspServerSpec[] = [
  {
    id: 'typescript',
    name: 'typescript-language-server',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    commands: [{ command: 'typescript-language-server', args: ['--stdio'] }],
    install: 'npm i -g typescript-language-server typescript',
    fallback: 'npx tsc --noEmit -p .',
    diagnosticsWaitMs: { first: 15_000, next: 5_000 },
  },
  {
    id: 'python',
    name: 'pyright',
    extensions: ['.py', '.pyi'],
    commands: [
      { command: 'pyright-langserver', args: ['--stdio'] },
      { command: 'basedpyright-langserver', args: ['--stdio'] },
      { command: 'pylsp', args: [] },
    ],
    install: 'npm i -g pyright (or pip install python-lsp-server)',
    fallback: 'python -m py_compile <file>',
    // pyright analyses the whole project before the first answer
    diagnosticsWaitMs: { first: 25_000, next: 8_000 },
  },
  { id: 'go', name: 'gopls', extensions: ['.go'], commands: [{ command: 'gopls', args: [] }], install: 'go install golang.org/x/tools/gopls@latest', fallback: 'go vet ./...', diagnosticsWaitMs: { first: 25_000, next: 8_000 } },
  { id: 'rust', name: 'rust-analyzer', extensions: ['.rs'], commands: [{ command: 'rust-analyzer', args: [] }], install: 'rustup component add rust-analyzer', fallback: 'cargo check', diagnosticsWaitMs: { first: 60_000, next: 20_000 } },
  { id: 'c', name: 'clangd', extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh'], commands: [{ command: 'clangd', args: [] }], install: 'install clangd (LLVM)', diagnosticsWaitMs: { first: 20_000, next: 8_000 } },
]

export const specForFile = (file: string, specs: LspServerSpec[] = LSP_SERVERS) => {
  const ext = path.extname(file).toLowerCase()
  return specs.find((s) => s.extensions.includes(ext))
}

const isExe = (p: string) => {
  try {
    const st = fs.statSync(p)
    return st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0)
  } catch {
    return false
  }
}

/** look for a command in the project's node_modules/.bin (walking up from root), then on PATH */
export function findExecutable(command: string, root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (path.isAbsolute(command)) return isExe(command) ? command : undefined
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()).concat('') : ['']
  const dirs: string[] = []
  for (let d = path.resolve(root); ; d = path.dirname(d)) {
    dirs.push(path.join(d, 'node_modules', '.bin'))
    if (path.dirname(d) === d) break
  }
  dirs.push(...(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean))
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, command + e)
    if (isExe(p)) return p
  }
  return undefined
}

/** split an override like `node /x/server.js --stdio` (double quotes group words) */
export function splitCommand(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2]!)
  return out
}

export type ResolvedServer = { spec: LspServerSpec; command: string; args: string[] } | { spec: LspServerSpec; missing: true; disabled?: boolean }

export function resolveServer(spec: LspServerSpec, root: string, env: NodeJS.ProcessEnv = process.env): ResolvedServer {
  const override = env[`ODE_LSP_${spec.id.toUpperCase()}`]?.trim()
  if (override === 'off' || env.ODE_LSP === 'off') return { spec, missing: true, disabled: true }
  if (override) {
    const [command, ...args] = splitCommand(override)
    return { spec, command: command!, args }
  }
  for (const c of spec.commands) {
    const exe = findExecutable(c.command, root, env)
    if (exe) return { spec, command: exe, args: c.args }
  }
  return { spec, missing: true }
}
