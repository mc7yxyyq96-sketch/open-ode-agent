/**
 * BL-355: the hard gate for actions that leave this computer or cannot be taken back, for background agents and assistant
 * chats (which act for the user while nobody watches). It runs inside the permission engine like the other safety
 * checks: the decision is always "ask", auto mode, allow rules and hooks cannot skip it, and "always allow" is never
 * offered. Clean-room: the lists below are ours, written for this product.
 *
 * What it can see: shell commands (after splitting `a && b | c`, wrappers like `env`/`nohup`/`bash -c` looked through)
 * and MCP tool names. What it cannot see: code a script runs (`python -c "requests.post(...)"`); that is what the
 * normal approval for Bash is for.
 */

/** the short reasons; these are the "why" part of `dangerous command: <why>` and are translated by the UIs */
export const OUTBOUND_WHY = [
  'pushes code to a remote',
  'sends an e-mail',
  'changes something on GitHub',
  'sends data to a web service',
  'publishes a package or image',
  'runs commands on, or copies files to, another machine',
  'changes a cluster, cloud account or hosted service',
  'sends, posts, pays or deletes through an MCP tool',
] as const
export type OutboundWhy = (typeof OUTBOUND_WHY)[number]

/** split into words, honouring quotes and backslashes (enough for matching; never executed) */
export function shellWords(cmd: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  let q: '"' | "'" | '' = ''
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!
    if (q) {
      if (c === q) q = ''
      else if (c === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      q = c
      has = true
    } else if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i]
      has = true
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
      has = true
    }
  }
  if (has || cur) out.push(cur)
  return out
}

const WRAPPERS = new Set(['env', 'command', 'nohup', 'time', 'nice', 'exec', 'builtin', 'stdbuf', 'setsid', 'timeout', 'sudo', 'doas', 'ionice', 'chronic'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish'])

/** the command's real words: `FOO=1 nohup env X=2 git push` → `git push` */
function realWords(words: string[]): string[] {
  let w = words
  for (let guard = 0; guard < 8 && w.length; guard++) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!)) {
      w = w.slice(1)
      continue
    }
    const base = baseName(w[0]!)
    if (WRAPPERS.has(base)) {
      // skip the wrapper's own options and, for timeout / nice, their number
      let i = 1
      while (i < w.length && (w[i]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]!) || (base === 'timeout' && /^\d+[smhd]?$/.test(w[i]!)))) i++
      w = w.slice(i)
      continue
    }
    break
  }
  return w
}

function baseName(p: string): string {
  return p.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '').toLowerCase()
}

const LOOPBACK = /^(?:https?:\/\/)?(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i

function gitSub(w: string[]): string | undefined {
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') {
      i++
      continue
    }
    if (a.startsWith('-')) continue
    return a
  }
  return undefined
}

const GH_READ = new Set(['view', 'list', 'status', 'diff', 'checks', 'download', 'checkout', 'browse', 'clone', 'watch', 'search', 'get', 'help', 'version', 'ls'])
const GH_WRITE_GROUPS = new Set(['pr', 'issue', 'release', 'repo', 'gist', 'workflow', 'run', 'secret', 'variable', 'label', 'ruleset', 'cache', 'project', 'ssh-key', 'gpg-key', 'codespace', 'org', 'discussion'])

function ghWrites(w: string[]): boolean {
  const group = w[1]
  if (!group) return false
  if (group === 'api') {
    const rest = w.slice(2)
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!
      let m: string | undefined
      if (a === '-X' || a === '--method') m = rest[i + 1]
      else if (/^-X./.test(a)) m = a.slice(2)
      else if (a.startsWith('--method=')) m = a.slice(9)
      if (m && !/^(?:GET|HEAD)$/i.test(m)) return true
      if (/^(?:-f|-F|--field|--raw-field|--input)(?:=|$)/.test(a) || /^-[fF]./.test(a)) return !(m && /^GET$/i.test(m))
    }
    return false
  }
  if (!GH_WRITE_GROUPS.has(group)) return false
  const action = w.slice(2).find((a) => !a.startsWith('-'))
  return !(action && GH_READ.has(action))
}

function curlSends(w: string[]): boolean {
  const urls = w.slice(1).filter((a) => /^(?:https?:\/\/|ftp:\/\/|[\w.-]+\.[a-z]{2,}(?:[:/]|$)|localhost|\d+\.\d+\.\d+\.\d+)/i.test(a))
  if (urls.length && urls.every((u) => LOOPBACK.test(u))) return false
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (a === '-X' || a === '--request') {
      if (!/^(?:GET|HEAD|OPTIONS)$/i.test(w[i + 1] ?? '')) return true
    } else if (/^-X./.test(a)) {
      if (!/^(?:GET|HEAD|OPTIONS)$/i.test(a.slice(2))) return true
    } else if (/^-[A-Za-z]+X$/.test(a)) {
      if (!/^(?:GET|HEAD|OPTIONS)$/i.test(w[i + 1] ?? '')) return true
    } else if (a.startsWith('--request=')) {
      if (!/^(?:GET|HEAD|OPTIONS)$/i.test(a.slice(10))) return true
    } else if (/^(?:-d|-F|-T|--data|--data-binary|--data-raw|--data-urlencode|--data-ascii|--form|--form-string|--upload-file|--json)(?:=|$)/.test(a)) return true
    else if (/^-[A-Za-z]*[dFT]/.test(a) && !a.startsWith('--')) return true
  }
  return false
}

function wgetSends(w: string[]): boolean {
  return w.some((a) => /^--(?:post-data|post-file|body-data|body-file)(?:=|$)/.test(a) || (/^--method=/.test(a) && !/^--method=(?:GET|HEAD)$/i.test(a)))
}

const MAILERS = new Set(['mail', 'mailx', 's-nail', 'sendmail', 'msmtp', 'ssmtp', 'mutt', 'neomutt', 'swaks', 'mailsend', 'postfix'])
const PUBLISH: Array<[string, RegExp]> = [
  ['npm', /^(?:publish|unpublish|deprecate|dist-tag)$/],
  ['pnpm', /^(?:publish|unpublish|deprecate)$/],
  ['yarn', /^(?:publish|npm)$/],
  ['bun', /^publish$/],
  ['cargo', /^(?:publish|yank)$/],
  ['twine', /^upload$/],
  ['gem', /^(?:push|yank)$/],
  ['docker', /^(?:push|manifest)$/],
  ['podman', /^push$/],
  ['helm', /^push$/],
  ['poetry', /^publish$/],
  ['uv', /^publish$/],
  ['flit', /^publish$/],
  ['vsce', /^publish$/],
  ['ovsx', /^publish$/],
]
const CLUSTER: Array<[string, RegExp]> = [
  ['kubectl', /^(?:apply|delete|create|patch|replace|scale|rollout|exec|drain|cordon|taint|annotate|label|edit|set|run|expose|cp)$/],
  ['helm', /^(?:install|upgrade|uninstall|rollback|delete)$/],
  ['terraform', /^(?:apply|destroy|import|taint|untaint|state)$/],
  ['tofu', /^(?:apply|destroy|import|taint|untaint|state)$/],
  ['pulumi', /^(?:up|destroy|refresh|import|cancel)$/],
  ['ansible-playbook', /^/],
]
const HOSTED = new Set(['vercel', 'netlify', 'fly', 'flyctl', 'wrangler', 'firebase', 'heroku', 'railway', 'surge', 'serverless', 'sls', 'cdk', 'sam', 'eb'])
const HOSTED_WRITE = /^(?:deploy|publish|release|promote|destroy|delete|remove|rm|scale|secrets?|env|rollback|up|launch|apps)$/
const CLOUD = new Set(['aws', 'gcloud', 'az', 'ibmcloud', 'doctl', 'oci', 'aliyun', 'ossutil', 'tccli'])
const CLOUD_READ = /^(?:describe|list|get|show|ls|read|info|version|help|config|configure|whoami|login|auth|search|lookup|head|query|view|status|check|validate|diff|plan|--version|--help|-h)(?:-|$)/

function remoteArg(w: string[]): boolean {
  // user@host:path, host:path (not a drive letter), rsync:// / ssh://
  return w.slice(1).some((a) => !a.startsWith('-') && (/^(?:rsync|ssh|sftp|scp):\/\//.test(a) || /^(?:[\w.-]+@)?[\w.-]*[A-Za-z][\w.-]*:(?!\/\/)[^\s]*$/.test(a) && !/^[A-Za-z]:[\\/]/.test(a)))
}

/** why one simple command leaves the computer or cannot be undone, or null */
function classify(cmd: string, depth = 0): OutboundWhy | null {
  const w = realWords(shellWords(cmd))
  if (!w.length) return null
  const head = baseName(w[0]!)
  if (SHELLS.has(head) && depth < 3) {
    const c = w.findIndex((a, i) => i > 0 && /^-[A-Za-z]*c$/.test(a))
    const inner = c > 0 ? w[c + 1] : undefined
    if (inner) return outboundBash(inner, depth + 1)
    return null
  }
  if (head === 'eval' && depth < 3) return outboundBash(w.slice(1).join(' '), depth + 1)
  if (head === 'xargs' || head === 'find' || head === 'parallel') {
    const tail = head === 'find' ? w.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok') : w.findIndex((a, i) => i > 0 && !a.startsWith('-'))
    if (tail >= 0 && depth < 3) {
      const rest = w.slice(tail + (head === 'find' ? 1 : 0)).filter((a) => a !== ';' && a !== '+' && a !== '{}')
      return classify(rest.join(' '), depth + 1)
    }
    return null
  }
  if (head === 'git') {
    const s = gitSub(w)
    if (s === 'push') return 'pushes code to a remote'
    if (s === 'send-email') return 'sends an e-mail'
    return null
  }
  if (head === 'hg' || head === 'svn' || head === 'fossil') return w.includes('push') || w.includes('commit') || w.includes('ci') ? 'pushes code to a remote' : null
  if (head === 'gh') return ghWrites(w) ? 'changes something on GitHub' : null
  if (head === 'curl') return curlSends(w) ? 'sends data to a web service' : null
  if (head === 'wget') return wgetSends(w) ? 'sends data to a web service' : null
  if (head === 'http' || head === 'https' || head === 'xh') {
    const m = w.slice(1).find((a) => /^(?:GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/i.test(a))
    const hasData = w.slice(1).some((a) => /^[\w.-]+(?:==?|:=|@)/.test(a) && !a.includes('://') && !/^[\w-]+:[^=]/.test(a))
    return (m && !/^(?:GET|HEAD|OPTIONS)$/i.test(m)) || (!m && hasData) ? 'sends data to a web service' : null
  }
  if (MAILERS.has(head)) return 'sends an e-mail'
  if (head === 'ssh' || head === 'sftp' || head === 'ftp' || head === 'telnet' || head === 'mosh') return 'runs commands on, or copies files to, another machine'
  if (head === 'scp' || head === 'rsync') return remoteArg(w) ? 'runs commands on, or copies files to, another machine' : null
  for (const [name, re] of PUBLISH) {
    if (head === name) {
      // options may carry a value (`pnpm --filter x publish`), so look at the first few words, not only the first
      if (w.slice(1, 7).some((a) => !a.startsWith('-') && re.test(a))) return 'publishes a package or image'
      if (name === 'docker' && w.includes('buildx') && w.includes('--push')) return 'publishes a package or image'
    }
  }
  if (head === 'docker' && w.includes('--push')) return 'publishes a package or image'
  for (const [name, re] of CLUSTER) {
    if (head === name) {
      if (w.slice(1, 7).some((a) => !a.startsWith('-') && re.test(a))) return 'changes a cluster, cloud account or hosted service'
    }
  }
  if (HOSTED.has(head)) return w.slice(1).some((a) => HOSTED_WRITE.test(a)) ? 'changes a cluster, cloud account or hosted service' : null
  if (CLOUD.has(head)) {
    const words = w.slice(1).filter((a) => !a.startsWith('-'))
    // `aws s3 ls`, `gcloud compute instances list`, `az vm show`: any read-only word after the service name
    if (!words.length) return null
    return words.slice(1, 5).some((a) => CLOUD_READ.test(a)) || CLOUD_READ.test(words[0]!) ? null : 'changes a cluster, cloud account or hosted service'
  }
  return null
}

/** the first reason any command of a shell line is irreversible / leaves the computer, or null */
export function outboundBash(command: string, depth = 0): OutboundWhy | null {
  // split on the shell's separators (quotes respected); the engine's own splitter is not needed for matching
  const parts: string[] = []
  let cur = ''
  let q: '"' | "'" | '' = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (q) {
      cur += c
      if (c === q) q = ''
      else if (c === '\\' && q === '"' && i + 1 < command.length) cur += command[++i]
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      cur += c
    } else if (c === '\\' && i + 1 < command.length) {
      cur += c + command[++i]
    } else if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '{' || c === '}' || c === '`') {
      parts.push(cur)
      cur = ''
    } else if (c === '$' && command[i + 1] === '(') {
      parts.push(cur)
      cur = ''
      i++
    } else cur += c
  }
  parts.push(cur)
  for (const p of parts) {
    const s = p.trim()
    if (!s) continue
    const why = classify(s, depth)
    if (why) return why
  }
  return null
}

const SEND_WORDS = new Set([
  'send', 'post', 'publish', 'delete', 'remove', 'destroy', 'pay', 'purchase', 'buy', 'order', 'transfer', 'merge', 'push', 'submit',
  'comment', 'reply', 'invite', 'share', 'tweet', 'forward', 'upload', 'book', 'cancel', 'approve', 'deploy', 'drop', 'trigger',
  'dispatch', 'notify', 'email', 'broadcast', 'refund', 'charge', 'unsubscribe', 'kick', 'ban', 'revoke', 'sign',
])
const READ_WORDS = new Set(['get', 'list', 'search', 'read', 'fetch', 'find', 'view', 'describe', 'query', 'show', 'check', 'count', 'lookup', 'preview', 'draft', 'is', 'has', 'dry'])
const WRITE_VERBS = new Set(['create', 'add', 'update', 'edit', 'set', 'write', 'open', 'close'])
const OUTSIDE_NOUNS = new Set(['issue', 'issues', 'pull', 'pr', 'comment', 'message', 'messages', 'post', 'event', 'invite', 'payment', 'charge', 'invoice', 'ticket', 'release', 'repository', 'repo', 'email', 'mail', 'tweet', 'review', 'reply', 'webhook', 'order', 'channel', 'record'])

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** an MCP tool (`mcp__server__tool`) whose name says it sends, posts, pays, deletes or changes something others see */
export function outboundMcp(tool: string): OutboundWhy | null {
  const m = /^mcp__[^_][^]*?__([^]+)$/.exec(tool)
  if (!m) return null
  const w = words(m[1]!)
  if (!w.length) return null
  if (READ_WORDS.has(w[0]!)) return null
  if (w.some((x) => SEND_WORDS.has(x))) return 'sends, posts, pays or deletes through an MCP tool'
  if (WRITE_VERBS.has(w[0]!) && w.slice(1).some((x) => OUTSIDE_NOUNS.has(x))) return 'sends, posts, pays or deletes through an MCP tool'
  return null
}

/** the gate: why this call leaves the computer or cannot be undone, or null */
export function outboundCheck(s: { tool: string; kind: 'read' | 'edit' | 'exec'; command?: string }): OutboundWhy | null {
  if (s.kind === 'exec' && s.command !== undefined) return outboundBash(s.command)
  if (s.tool.startsWith('mcp__')) return outboundMcp(s.tool)
  return null
}
