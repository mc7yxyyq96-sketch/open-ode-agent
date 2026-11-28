import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, MemorySessionStore, PermissionEngine, ScriptedMockModel, type MockStep } from '../src'
import { OUTBOUND_WHY, outboundBash, outboundCheck, outboundMcp, shellWords } from '../src/permission/outbound'

// BL-355: the hard gate for actions that leave the computer or cannot be undone (bots, assistant chats)
const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'outbound-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('BL-355 shell commands that leave the computer', () => {
  const gated: Array<[string, string]> = [
    ['git push', 'pushes code to a remote'],
    ['git push origin main', 'pushes code to a remote'],
    ['git -C /repo push', 'pushes code to a remote'],
    ['git -c user.name=x push --tags', 'pushes code to a remote'],
    ['cd repo && git add . && git push', 'pushes code to a remote'],
    ['GIT_SSH_COMMAND=ssh git push', 'pushes code to a remote'],
    ['nohup env X=1 git push &', 'pushes code to a remote'],
    ['bash -c "git push origin main"', 'pushes code to a remote'],
    ["sh -lc 'echo hi; git push'", 'pushes code to a remote'],
    ['eval "git push"', 'pushes code to a remote'],
    ['echo $(git push)', 'pushes code to a remote'],
    ['find . -name x -exec git push \\;', 'pushes code to a remote'],
    ['git send-email patch.eml', 'sends an e-mail'],
    ['mail -s hi bob@example.com < body.txt', 'sends an e-mail'],
    ['/usr/sbin/sendmail -t < msg', 'sends an e-mail'],
    ['gh pr create --title x', 'changes something on GitHub'],
    ['gh pr merge 12', 'changes something on GitHub'],
    ['gh issue comment 3 -b ok', 'changes something on GitHub'],
    ['gh release create v1', 'changes something on GitHub'],
    ['gh api repos/o/r/issues -f title=x', 'changes something on GitHub'],
    ['gh api -X DELETE repos/o/r', 'changes something on GitHub'],
    ['gh api --method=POST /x', 'changes something on GitHub'],
    ['curl -X POST https://api.example.com/x', 'sends data to a web service'],
    ['curl -XPUT https://api.example.com/x', 'sends data to a web service'],
    ['curl -d "a=1" https://example.com', 'sends data to a web service'],
    ['curl -sSd @file https://example.com', 'sends data to a web service'],
    ['curl --data-binary @f https://example.com', 'sends data to a web service'],
    ['curl -F file=@x https://example.com/up', 'sends data to a web service'],
    ['curl -T report.pdf https://example.com/', 'sends data to a web service'],
    ['curl --json \'{"a":1}\' https://example.com', 'sends data to a web service'],
    ['wget --post-data=a=1 https://example.com', 'sends data to a web service'],
    ['http POST example.com/x a=1', 'sends data to a web service'],
    ['npm publish', 'publishes a package or image'],
    ['pnpm --filter x publish', 'publishes a package or image'],
    ['cargo publish', 'publishes a package or image'],
    ['twine upload dist/*', 'publishes a package or image'],
    ['docker push me/app:1', 'publishes a package or image'],
    ['docker buildx build --push .', 'publishes a package or image'],
    ['ssh me@box rm -rf /tmp/x', 'runs commands on, or copies files to, another machine'],
    ['scp a.txt me@box:/tmp/', 'runs commands on, or copies files to, another machine'],
    ['rsync -av dist/ me@box:/srv/www', 'runs commands on, or copies files to, another machine'],
    ['rsync -av dist/ box:/srv/www', 'runs commands on, or copies files to, another machine'],
    ['kubectl apply -f x.yaml', 'changes a cluster, cloud account or hosted service'],
    ['kubectl --context prod delete pod x', 'changes a cluster, cloud account or hosted service'],
    ['helm upgrade app ./chart', 'changes a cluster, cloud account or hosted service'],
    ['terraform apply -auto-approve', 'changes a cluster, cloud account or hosted service'],
    ['aws s3 rm s3://b/x', 'changes a cluster, cloud account or hosted service'],
    ['aws ec2 terminate-instances --instance-ids i-1', 'changes a cluster, cloud account or hosted service'],
    ['vercel deploy --prod', 'changes a cluster, cloud account or hosted service'],
    ['wrangler publish', 'changes a cluster, cloud account or hosted service'],
  ]
  it.each(gated)('%s', (cmd, why) => {
    expect(outboundBash(cmd)).toBe(why)
  })

  const fine = [
    'git status',
    'git log --oneline -5',
    'git diff HEAD~1',
    'git commit -m "push the button"',
    'git remote -v',
    'git pull --rebase',
    'git fetch origin',
    'echo "git push is next"',
    'grep -rn "git push" docs/',
    'ls -la && cat README.md',
    'curl https://example.com/data.json',
    'curl -sSL -H "Accept: application/json" https://api.example.com/x',
    'curl -I https://example.com',
    'curl -X GET https://example.com',
    'curl -d "a=1" http://localhost:3000/hook',
    'curl -X POST http://127.0.0.1:8080/x',
    'wget https://example.com/file.zip',
    'gh pr view 12',
    'gh pr list --state open',
    'gh issue view 4',
    'gh repo clone o/r',
    'gh api repos/o/r/issues',
    'gh api -X GET repos/o/r',
    'gh auth status',
    'npm install',
    'npm run build',
    'pnpm test',
    'cargo build',
    'docker ps',
    'docker build -t x .',
    'rsync -av src/ dest/',
    'scp a.txt b.txt',
    'cp a b && mv b c',
    'kubectl get pods',
    'kubectl logs x',
    'terraform plan',
    'aws s3 ls',
    'aws ec2 describe-instances',
    'gcloud compute instances list',
    'vercel list',
    'python script.py',
    '',
    '   ',
  ]
  it.each(fine)('not gated: %s', (cmd) => {
    expect(outboundBash(cmd)).toBeNull()
  })

  it('the whys are the translated list', () => {
    for (const [, why] of gated) expect(OUTBOUND_WHY).toContain(why)
  })

  it('shellWords handles quotes and escapes', () => {
    expect(shellWords(`curl -d "a b" 'c d' e\\ f`)).toEqual(['curl', '-d', 'a b', 'c d', 'e f'])
    expect(shellWords('x "" y')).toEqual(['x', '', 'y'])
  })
})

describe('BL-355 MCP tools', () => {
  it.each([
    'mcp__slack__send_message',
    'mcp__mail__sendEmail',
    'mcp__github__create_issue',
    'mcp__github__merge_pull_request',
    'mcp__github__add_issue_comment',
    'mcp__pay__create_payment',
    'mcp__files__delete_file',
    'mcp__x__post_tweet',
    'mcp__cal__create_event',
    'mcp__shop-api__place-order-and-pay',
  ])('%s asks', (tool) => {
    expect(outboundMcp(tool)).toBe('sends, posts, pays or deletes through an MCP tool')
  })
  it.each([
    'mcp__github__get_issue',
    'mcp__github__list_pull_requests',
    'mcp__slack__search_messages',
    'mcp__slack__read_channel',
    'mcp__mail__get_send_status',
    'mcp__files__read_file',
    'mcp__files__create_directory',
    'mcp__db__query',
    'mcp__mail__draft_email',
    'WebFetch',
    'Read',
  ])('%s is not gated', (tool) => {
    expect(outboundMcp(tool)).toBeNull()
  })
  it('outboundCheck picks by kind', () => {
    expect(outboundCheck({ tool: 'Bash', kind: 'exec', command: 'git push' })).toBe('pushes code to a remote')
    expect(outboundCheck({ tool: 'mcp__a__send_x', kind: 'exec' })).not.toBeNull()
    expect(outboundCheck({ tool: 'Write', kind: 'edit' })).toBeNull()
  })
})

describe('BL-355 the engine', () => {
  const cwd = '/work/bot'
  const bash = (command: string) => ({ tool: 'Bash', kind: 'exec' as const, command })

  it('asks in every mode, rules and auto mode cannot skip it, and it is a safety ask', () => {
    for (const mode of ['default', 'acceptEdits', 'auto'] as const) {
      const e = new PermissionEngine({ mode, cwd, outbound: true, rules: { allow: ['Bash', 'Bash(git *)', 'Bash(git push*)'] } })
      const r = e.evaluate(bash('git push origin main'))
      expect([mode, r.decision, r.safety]).toEqual([mode, 'ask', true])
      expect(r.reason).toBe('dangerous command: pushes code to a remote')
    }
  })

  it('deny rules still win', () => {
    const e = new PermissionEngine({ mode: 'auto', cwd, outbound: true, rules: { deny: ['Bash(git push*)'] } })
    expect(e.evaluate(bash('git push')).decision).toBe('deny')
  })

  it('other commands are untouched (auto allows, default asks as before)', () => {
    expect(new PermissionEngine({ mode: 'auto', cwd, outbound: true }).evaluate(bash('git status')).decision).toBe('allow')
    expect(new PermissionEngine({ mode: 'default', cwd, outbound: true }).evaluate(bash('git status')).reason).toBe('commands require approval')
    expect(new PermissionEngine({ mode: 'auto', cwd, outbound: true, rules: { allow: ['Bash(git status*)'] } }).evaluate(bash('git status')).reason).toBe('allowed by rule Bash(git status*)')
  })

  it('without the gate (coding chats) nothing changes', () => {
    const e = new PermissionEngine({ mode: 'auto', cwd })
    expect(e.outbound).toBe(false)
    expect(e.evaluate(bash('git push origin main')).decision).toBe('allow')
    expect(e.evaluate({ tool: 'mcp__slack__send_message', kind: 'exec' }).decision).toBe('allow')
  })

  it('MCP send tools ask in auto mode; reads do not', () => {
    const e = new PermissionEngine({ mode: 'auto', cwd, outbound: true })
    expect(e.evaluate({ tool: 'mcp__slack__send_message', kind: 'exec' }).decision).toBe('ask')
    expect(e.evaluate({ tool: 'mcp__slack__read_channel', kind: 'exec' }).decision).toBe('allow')
  })
})

describe('BL-355 in a session', () => {
  async function run(opts: Record<string, unknown>, command: string) {
    const cwd = tmp()
    const steps: MockStep[][] = [[{ toolCalls: [{ name: 'Bash', input: { command } }] }, { text: 'done' }]]
    const s = createSession({ model: new ScriptedMockModel(steps.flat()), cwd, home: tmp(), skillDirs: [], store: new MemorySessionStore(), mode: 'auto', ...opts })
    const asks: any[] = []
    for await (const e of s.send('go')) {
      if (e.type === 'permission.request') {
        asks.push(e)
        s.respond(e.requestId, 'deny')
      }
    }
    return { asks }
  }



  it('a coding chat in auto mode is not asked (the user chose auto)', async () => {
    const { asks } = await run({}, 'git push origin main')
    expect(asks).toHaveLength(0)
  })

  it('outboundGate:true turns it on for a coding chat, false turns it off for a bot', async () => {
    expect((await run({ outboundGate: true }, 'git push')).asks).toHaveLength(1)
    expect((await run({ bot: { project: true }, outboundGate: false }, 'git push')).asks).toHaveLength(0)
  })
})
