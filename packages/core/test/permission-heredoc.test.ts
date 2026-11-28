import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, PermissionEngine, ScriptedMockModel, splitBashCommand, type AgentEvent, type CommandShell } from '../src'

// The owner's Windows desktop: Always allow on `python - <<'PY' … PY` saved Bash(python -*), then the next
// command — `cd model-files` plus another quoted heredoc — asked again. Heredoc bodies were split into
// shell commands, so the saved rule never covered the line it was offered for.

const cwd = '/work/proj'
const bash = (command: string) => ({ tool: 'Bash', kind: 'exec' as const, command })

const FIRST = `python - <<'PY'
import json, io
d=json.load(io.open("gate_rows_s256.json", encoding="utf-8"))
print("type:", type(d).__name__)
if isinstance(d, dict):
    print("keys:", list(d.keys()))
    for k in list(d.keys())[:2]:
        print(k, "->", json.dumps(d[k], ensure_ascii=False)[:500])
elif isinstance(d, list):
    print("len:", len(d))
    print("row0:", json.dumps(d[0], ensure_ascii=False)[:800])
PY`

const SECOND = `cd model-files
python - <<'PY'
import json, io
d=json.load(io.open("gate_rows_s256.json", encoding="utf-8"))
print("window:", d["window"], "head_max_len:", d["head_max_len"])
print("calibration:", d["calibration"])
rows=d["rows"]; print("rows:", len(rows))
print("\\nrow0:", json.dumps(rows[0], ensure_ascii=False, indent=2)[:1200])
# 统计 question type
from collections import Counter
print("\\ntypes:", Counter(r.get("question",{}).get("type") for r in rows))
PY`

const nl = (s: string, ending: '\n' | '\r\n') => s.replace(/\n/g, ending)

describe('heredoc bodies are not shell commands', () => {
  it('keeps a quoted heredoc as one command and still pulls $(…) out of an unquoted one', () => {
    expect(splitBashCommand(FIRST)).toEqual(["python - <<'PY'"])
    expect(splitBashCommand("python - <<PY\n$(rm -rf /tmp/x)\nPY")).toEqual(['python - <<PY', 'rm -rf /tmp/x'])
    expect(splitBashCommand("python - <<'PY'\n$(rm -rf /)\nPY")).toEqual(["python - <<'PY'"])
    expect(splitBashCommand("cat <<'A' <<'B'\none\nA\ntwo\nB\necho done")).toEqual(["cat <<'A' <<'B'", 'echo done'])
    expect(splitBashCommand('cat <<EOF | wc -l\nhello\nEOF')).toEqual(['cat <<EOF', 'wc -l'])
    expect(splitBashCommand('cat <<< hello')).toEqual(['cat <<< hello'])
    expect(splitBashCommand("python - <<'PY'\nno closing tag")).toBeNull()
    // a # comment is not a heredoc, so the next line is still a command
    expect(splitBashCommand("echo ok # <<'PY'\nrm -rf /\n")).toEqual(['echo ok', 'rm -rf /'])
  })

  it('strips CR from CRLF heredocs and does not treat a backslash subdir cd as a second program', () => {
    const cr = nl(`cd model-files\\sub\npython - <<'PY'\nprint(1)\nPY`, '\r\n')
    expect(splitBashCommand(cr)).toEqual(["cd model-files\\sub", "python - <<'PY'"])
  })
})

describe('Always allow covers the next heredoc of the same form', () => {
  const shells: CommandShell[] = ['bash']

  it.each(shells)('screenshot sequence on %s, LF and CRLF', (shell) => {
    for (const ending of ['\n', '\r\n'] as const) {
      const e = new PermissionEngine({ cwd, shell })
      const first = nl(FIRST, ending)
      const second = nl(ending === '\n' ? SECOND : `cd "model-files"\n${SECOND.slice(SECOND.indexOf('python'))}`, ending)
      expect(e.suggestRule(bash(first)), ending).toBe('Bash(python -*)')
      // the offered rule has to actually allow this command, or the bar must not offer it
      expect(e.reusableRule(bash(first)), ending).toBe('Bash(python -*)')
      e.addAllowRule('Bash(python -*)')
      expect(e.evaluate(bash(first)), ending).toMatchObject({ decision: 'allow' })
      expect(e.evaluate(bash(second)), ending).toMatchObject({ decision: 'allow', reason: 'allowed by rule Bash(python -*)' })
      // a different program still asks; a cd outside the workspace still asks
      expect(e.evaluate(bash('python script.py')), ending).toMatchObject({ decision: 'ask' })
      expect(e.evaluate(bash(`cd /etc\npython - <<'PY'\nprint(1)\nPY`)), ending).toMatchObject({ decision: 'ask' })
    }
  })

  it('Git Bash (win32 bash parser) allows a backslash subdir cd plus the heredoc', () => {
    const e = new PermissionEngine({ cwd, shell: 'bash' })
    const cmd = nl(`cd model-files\\sub\npython - <<'PY'\nprint(1)\nPY`, '\r\n')
    e.addAllowRule('Bash(python -*)')
    expect(e.isWorkspaceCd('cd model-files\\sub')).toBe(true)
    expect(e.evaluate(bash(cmd)).decision).toBe('allow')
    expect(e.reusableRule(bash(cmd))).toBe('Bash(python -*)')
  })

  it('deny rules still win, and a dangerous command stays once-only', () => {
    const denied = new PermissionEngine({ cwd, rules: { deny: ['Bash(python *)'] } })
    expect(denied.evaluate(bash(FIRST)).decision).toBe('deny')
    // the script text is not a shell command, so a deny rule for `import` does not fire
    const importDeny = new PermissionEngine({ cwd, rules: { deny: ['Bash(import *)'], allow: ['Bash(python -*)'] } })
    expect(importDeny.evaluate(bash(FIRST)).decision).toBe('allow')
    const unquoted = "python - <<PY\n$(rm -rf /)\nPY"
    expect(new PermissionEngine({ cwd, mode: 'auto', rules: { allow: ['Bash(python -*)'] } }).evaluate(bash(unquoted))).toMatchObject({
      decision: 'ask',
      safety: true,
    })
    expect(new PermissionEngine({ cwd, mode: 'auto', rules: { deny: ['Bash(rm *)'] } }).evaluate(bash(unquoted)).decision).toBe('deny')
    const sudo = new PermissionEngine({ cwd, mode: 'auto', rules: { allow: ['Bash'] } })
    expect(sudo.evaluate(bash('sudo true'))).toMatchObject({ decision: 'ask', safety: true })
    expect(sudo.reusableRule(bash('sudo true'))).toBeUndefined()
    expect(sudo.reusableRule(bash('rm -rf build'))).toBeUndefined()
  })

  it('does not offer Always allow when one prefix cannot cover the line', () => {
    const e = new PermissionEngine({ cwd })
    const mixed = 'git status && npm test'
    expect(e.suggestRule(bash(mixed))).toBe('Bash(git status*)')
    expect(e.reusableRule(bash(mixed))).toBeUndefined()
    const piped = 'cd /tmp/ws && node --test 2>&1 | tail -12'
    const pipeEngine = new PermissionEngine({ cwd: '/tmp/ws' })
    expect(pipeEngine.suggestRule(bash(piped))).toBe('Bash(node --test*)')
    expect(pipeEngine.reusableRule(bash(piped))).toBe('Bash(node --test*)')
    pipeEngine.addAllowRule('Bash(node --test*)')
    expect(pipeEngine.evaluate(bash(piped)).decision).toBe('allow')
    expect(pipeEngine.evaluate(bash('node --test | bash')).decision).toBe('ask')
    expect(pipeEngine.evaluate(bash('node --test | head /etc/passwd')).decision).toBe('ask')
    // an ask rule still beats the allow rule, so Always allow is not offered
    const ask = new PermissionEngine({ cwd, rules: { ask: ['Bash(npm *)'] } })
    expect(ask.reusableRule(bash('npm test'))).toBeUndefined()
  })

  it('explainCommand names the cd and the output filter, not the heredoc body', () => {
    const e = new PermissionEngine({ cwd, rules: { allow: ['Bash(python -*)'] } })
    const x = e.explainCommand(`cd model-files\npython - <<'PY'\nimport json, io\nPY\nhead -5`)
    // head is a second real program here? python is first real, head is a filter
    expect(x.commands.map((c) => c.command)).toEqual(["cd model-files", "python - <<'PY'", 'head -5'])
    expect(x.commands.map((c) => c.workspaceCd ?? c.safeFilter ?? c.rule?.list)).toEqual([true, 'allow', true])
    expect(x.result.decision).toBe('allow')
  })
})

describe('session: Always allow on the screenshot heredoc', () => {
  it('the next cd + heredoc in the same chat does not ask again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-heredoc-'))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-heredoc-home-'))
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Bash', input: { command: FIRST } }] },
      { toolCalls: [{ name: 'Bash', input: { command: SECOND } }] },
      { text: 'done' },
    ])
    const s = createSession({ model, cwd: dir, home, skillDirs: [], store: new MemorySessionStore() })
    const asks: Array<Extract<AgentEvent, { type: 'permission.request' }>> = []
    for await (const e of s.send('go')) {
      if (e.type !== 'permission.request') continue
      asks.push(e)
      s.respond(e.requestId, 'approve_always')
    }
    expect(asks).toHaveLength(1)
    expect(asks[0]!.suggestedRule).toBe('Bash(python -*)')
    expect(s.permissions.rules().allow).toContain('Bash(python -*)')
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('a line two programs share offers no rule, and approve_always does not pretend to save one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-heredoc-'))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-heredoc-home-'))
    const mixed = 'git status && npm test'
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Bash', input: { command: mixed } }] },
      { toolCalls: [{ name: 'Bash', input: { command: mixed } }] },
      { text: 'done' },
    ])
    const s = createSession({ model, cwd: dir, home, skillDirs: [], store: new MemorySessionStore() })
    const asks: Array<Extract<AgentEvent, { type: 'permission.request' }>> = []
    for await (const e of s.send('go')) {
      if (e.type !== 'permission.request') continue
      asks.push(e)
      s.respond(e.requestId, 'approve_always')
    }
    expect(asks).toHaveLength(2)
    expect(asks[0]!.suggestedRule).toBeUndefined()
    expect(asks[1]!.suggestedRule).toBeUndefined()
    expect(s.permissions.rules().allow ?? []).not.toContain('Bash(git status*)')
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })
})

describe('here-document bodies that still run code', () => {
  const engine = (allow: string[], deny: string[] = []) => new PermissionEngine({ cwd, shell: 'bash', mode: 'default', rules: { allow, deny, ask: [] } })

  it('a command substitution inside arithmetic in an unquoted body is still checked', () => {
    const e = engine(['Bash(cat:*)'])
    for (const body of ['$(( $(rm -rf x) ))', '$(( `rm -rf x` ))', '$[ $(rm -rf x) ]']) {
      const cmd = `cat <<EOF\n${body}\nEOF`
      expect(splitBashCommand(cmd)).toContain('rm -rf x')
      expect(e.evaluate(bash(cmd)).decision).toBe('ask')
    }
    expect(splitBashCommand('cat <<EOF\n$(( 1 + (2 * 3) ))\nEOF')).toEqual(['cat <<EOF'])
  })

  it('a body fed to a shell is commands: deny rules see it, quoted or not, direct or piped', () => {
    const e = engine(['Bash(bash:*)', 'Bash(sh:*)', 'Bash(cat:*)'], ['Bash(rm:*)'])
    for (const cmd of ["bash <<'EOF'\nrm -rf x\nEOF", 'sh <<EOF\nrm -rf x\nEOF', "cat <<'EOF' | sh\nrm -rf x\nEOF", "bash -s <<-'EOF'\n\trm -rf x\n\tEOF"]) {
      expect(e.evaluate(bash(cmd)).decision).toBe('deny')
    }
    expect(e.evaluate(bash("cat <<'EOF'\nrm -rf x\nEOF")).decision).toBe('allow')
  })
})
