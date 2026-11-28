
type Tr = (en: string, vars?: Record<string, string | number>) => string
const fill: Tr = (en, vars) => (vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en)

/** BL-106b: "Open in editor" from the code peek — editor presets and command templates (pure, shared by main + renderer). */

export interface EditorPreset {
  id: string
  label: string
  /** executable names looked up on PATH (first found wins) */
  bins: string[]
  /** argument template; {file} {line} {col} are filled in per call */
  args: string[]
  /** macOS app bundles to try when the command line tool is not on PATH */
  macApp?: string[]
}

export const EDITOR_PRESETS: EditorPreset[] = [
  { id: 'vscode', label: 'VS Code', bins: ['code'], args: ['-g', '{file}:{line}:{col}'], macApp: ['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'] },
  { id: 'cursor', label: 'Cursor', bins: ['cursor'], args: ['-g', '{file}:{line}:{col}'], macApp: ['/Applications/Cursor.app/Contents/Resources/app/bin/cursor'] },
  { id: 'windsurf', label: 'Windsurf', bins: ['windsurf'], args: ['-g', '{file}:{line}:{col}'] },
  { id: 'vscodium', label: 'VSCodium', bins: ['codium'], args: ['-g', '{file}:{line}:{col}'] },
  { id: 'zed', label: 'Zed', bins: ['zed', 'zeditor'], args: ['{file}:{line}:{col}'], macApp: ['/Applications/Zed.app/Contents/MacOS/cli'] },
  { id: 'sublime', label: 'Sublime Text', bins: ['subl'], args: ['{file}:{line}:{col}'], macApp: ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl'] },
  { id: 'idea', label: 'IntelliJ IDEA', bins: ['idea', 'idea.sh'], args: ['--line', '{line}', '--column', '{col0}', '{file}'] },
  { id: 'webstorm', label: 'WebStorm', bins: ['webstorm', 'webstorm.sh'], args: ['--line', '{line}', '--column', '{col0}', '{file}'] },
  { id: 'pycharm', label: 'PyCharm', bins: ['pycharm', 'pycharm.sh', 'charm'], args: ['--line', '{line}', '--column', '{col0}', '{file}'] },
  { id: 'gvim', label: 'gVim', bins: ['gvim'], args: ['+{line}', '{file}'] },
  { id: 'kate', label: 'Kate', bins: ['kate'], args: ['-l', '{line}', '-c', '{col0}', '{file}'] },
]

/** what the user picked: a preset, their own command line, or nothing (reveal the file in the folder) */
export type EditorChoice = { preset: string } | { custom: string } | null

export interface EditorState {
  choice: EditorChoice
  /** presets found on this machine */
  found: Array<{ id: string; label: string }>
}

export type OpenResult = { ok: true; how: 'editor' | 'reveal'; label?: string } | { ok: false; error: string }

/** split a command line into words: spaces separate, "double" and 'single' quotes group, backslash escapes inside double quotes */
export function splitCommand(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  let q: '"' | "'" | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (q) {
      if (c === q) q = null
      else if (q === '"' && c === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i]
      else cur += c
    } else if (c === '"' || c === "'") (q = c, (has = true))
    else if (/\s/.test(c)) {
      if (has || cur) out.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (q) throw new Error('Unclosed quote in the editor command')
  if (has || cur) out.push(cur)
  return out
}

const PLACEHOLDER = /\{(file|line|col|col0|dir)\}/g

/** check a custom command line; returns an error message or undefined. BL-107b: `tr` translates (the renderer passes `t`). */
export function checkCustom(line: string, tr: Tr = fill): string | undefined {
  let words: string[]
  try {
    words = splitCommand(line.trim())
  } catch (e) {
    return tr((e as Error).message)
  }
  if (!words.length) return tr('Type a command, e.g. code -g {file}:{line}')
  if (/\{(file|line|col|col0|dir)\}/.test(words[0]!)) return tr('The first word must be the program, not a placeholder')
  const unknown = line.match(/\{[a-z0-9]+\}/gi)?.find((p) => !/^\{(file|line|col|col0|dir)\}$/.test(p))
  if (unknown) return tr('Unknown placeholder {placeholder} (use {file}, {line}, {col})', { placeholder: unknown, file: '{file}', line: '{line}', col: '{col}' })
  if (line.length > 400) return tr('Command is too long')
  return undefined
}

/** fill a template for one file; without {file} anywhere the path goes last */
export function fillArgs(args: string[], at: { file: string; line?: number; col?: number; dir?: string }): string[] {
  const line = Math.max(1, Math.floor(at.line ?? 1))
  const col = Math.max(1, Math.floor(at.col ?? 1))
  const vals: Record<string, string> = { file: at.file, line: String(line), col: String(col), col0: String(col - 1), dir: at.dir ?? '' }
  const out = args.map((a) => a.replace(PLACEHOLDER, (_m, k: string) => vals[k]!))
  if (!args.some((a) => a.includes('{file}'))) out.push(at.file)
  return out
}

/** program + arguments for a choice (custom: first word is the program); undefined = no editor (reveal instead) */
export function commandFor(choice: EditorChoice, resolveBin: (p: EditorPreset) => string | undefined, at: { file: string; line?: number; col?: number; dir?: string }): { bin: string; args: string[]; label: string } | undefined {
  if (!choice) return undefined
  if ('preset' in choice) {
    const p = EDITOR_PRESETS.find((x) => x.id === choice.preset)
    const bin = p && resolveBin(p)
    return p && bin ? { bin, args: fillArgs(p.args, at), label: p.label } : undefined
  }
  const words = splitCommand(choice.custom.trim())
  if (!words.length) return undefined
  return { bin: words[0]!, args: fillArgs(words.slice(1), at), label: words[0]!.split(/[\\/]/).pop()! }
}

/** parse what the renderer sent (never trust the shape) */
export function parseChoice(v: unknown): EditorChoice | undefined {
  if (v === null) return null
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (typeof o.preset === 'string' && EDITOR_PRESETS.some((p) => p.id === o.preset)) return { preset: o.preset }
  if (typeof o.custom === 'string' && !checkCustom(o.custom)) return { custom: o.custom.trim() }
  return undefined
}

/** button label / tooltip (BL-107b: `tr` translates) */
export function editorLabel(state: EditorState | undefined, tr: Tr = fill): string {
  const c = state?.choice
  if (!c) return tr('Reveal in folder')
  if ('preset' in c) return tr('Open in {editor}', { editor: EDITOR_PRESETS.find((p) => p.id === c.preset)?.label ?? tr('editor') })
  return tr('Open with {editor}', { editor: splitCommand(c.custom)[0]?.split(/[\\/]/).pop() ?? tr('editor') })
}

/** first run: the first editor found on this machine (VS Code-like editors come first in the preset list) */
export function defaultChoice(found: Array<{ id: string }>): EditorChoice {
  return found[0] ? { preset: found[0].id } : null
}

/** a file the peek showed, as an absolute path inside `cwd`; undefined when it would leave the folder */
export function insideWorkspace(cwd: string, file: string, sep = '/'): string | undefined {
  if (!cwd || !file || file.includes('\0')) return undefined
  const norm = (p: string) => p.replace(/\\/g, '/')
  const base = norm(cwd).replace(/\/+$/, '')
  const f = norm(file)
  const abs = /^([a-zA-Z]:)?\//.test(f) ? f : `${base}/${f}`
  const parts: string[] = []
  for (const s of abs.split('/')) {
    if (s === '' || s === '.') continue
    if (s === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else parts.push(s)
  }
  const lead = /^[a-zA-Z]:$/.test(parts[0] ?? '') ? '' : '/'
  const joined = lead + parts.join('/')
  const root = (/^[a-zA-Z]:/.test(base) ? '' : '/') + base.split('/').filter(Boolean).join('/')
  if (joined !== root && !joined.startsWith(root + '/')) return undefined
  return sep === '/' ? joined : joined.replace(/\//g, sep)
}
