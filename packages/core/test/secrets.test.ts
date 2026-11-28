import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  countSecrets,
  exportSession,
  HookRunner,
  isSecretEnv,
  readHookLog,
  redactDeep,
  redactSecrets,
  REDACTED,
  registerSecret,
  secretEnvValues,
  unregisterSecret,
  type SessionMeta,
} from '../src'

// Fake keys, assembled at runtime so no real-looking literal sits in the repo.
const fake = (prefix: string, n: number, ch = 'x') => prefix + ch.repeat(n)
const OPENAI = fake('sk-proj-', 40, 'A')
const ANTHROPIC = fake('sk-ant-api03-', 40, 'b')
const GITHUB = fake('ghp_', 36, 'C')
const AWS = 'AKIA' + 'Q'.repeat(16)
const SLACK = fake('xoxb-', 24, '1')
const GOOGLE = 'AIza' + 'D'.repeat(35)
const NOENV: NodeJS.ProcessEnv = {}

afterEach(() => unregisterSecret())

describe('redactSecrets', () => {
  it('hides well-known key formats', () => {
    for (const k of [OPENAI, ANTHROPIC, GITHUB, AWS, SLACK, GOOGLE]) {
      const out = redactSecrets(`key is ${k} ok`, { env: NOENV })
      expect(out).toBe(`key is ${REDACTED} ok`)
    }
  })

  it('keeps the label of bearer headers, URL credentials and NAME=value assignments', () => {
    const text = [
      'Authorization: Bearer abcdefghijklmnop.qrstuv',
      'git clone https://bob:hunter2hunter2@example.com/repo.git',
      'DEEPSEEK_API_KEY=abcdef1234567890abcdef',
      '"client_secret": "zzzzzzzzzzzzzzzz"',
    ].join('\n')
    const out = redactSecrets(text, { env: NOENV })
    expect(out).toContain(`Authorization: Bearer ${REDACTED}`)
    expect(out).toContain(`https://bob:${REDACTED}@example.com`)
    expect(out).toContain(`DEEPSEEK_API_KEY=${REDACTED}`)
    expect(out).toContain(`"client_secret": "${REDACTED}"`)
    expect(out).not.toMatch(/hunter2|abcdef1234567890|zzzzzzzz/)
  })

  it('hides private key blocks', () => {
    const pem = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1rZXktdjEAAAAA', '-----END OPENSSH PRIVATE KEY-----'].join('\n')
    expect(redactSecrets(`before\n${pem}\nafter`, { env: NOENV })).toBe(`before\n${REDACTED}\nafter`)
  })

  it('leaves ordinary text alone', () => {
    const text = [
      'const API_KEY = process.env.DEEPSEEK_API_KEY',
      'max_tokens: 4096, "inputTokens": 123456789',
      'see task-abcdefghijklmnopqrstuvwxyz and the risk-assessment-document-final',
      'TOKEN_LIMIT=$LIMIT',
    ].join('\n')
    expect(redactSecrets(text, { env: NOENV })).toBe(text)
  })

  it('hides exact secret values from the environment and registered keys, even without a known format', () => {
    const env = { MY_SERVICE_TOKEN: 'plainlookingvalue42', HOME: '/home/me', PATH: '/usr/bin', DEBUG: 'true', SHORT_KEY: 'abc' }
    expect(secretEnvValues(env)).toEqual(['plainlookingvalue42'])
    expect(redactSecrets('value=plainlookingvalue42 home=/home/me', { env, patterns: false })).toBe(`value=${REDACTED} home=/home/me`)
    registerSecret('vaultkeyfromdesktop99')
    expect(redactSecrets('use vaultkeyfromdesktop99 now', { env: NOENV, patterns: false })).toBe(`use ${REDACTED} now`)
    expect(isSecretEnv('SSH_AUTH_SOCK', '/tmp/ssh-agent.sock')).toBe(false)
    expect(isSecretEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus')).toBe(false)
  })

  it('counts and deep-redacts', () => {
    expect(countSecrets(`${OPENAI} and ${GITHUB}`, { env: NOENV })).toBe(2)
    const v = redactDeep({ a: [`x ${AWS}`, 3, null], b: { c: GOOGLE }, d: true }, { env: NOENV })
    expect(v).toEqual({ a: [`x ${REDACTED}`, 3, null], b: { c: REDACTED }, d: true })
  })
})

const meta: SessionMeta = { id: '12345678-aaaa', title: 'Keys', cwd: '/tmp/p', model: 'mock/m', createdAt: '2026-10-29T10:00:00.000Z', updatedAt: '2026-10-29T10:00:00.000Z' } as SessionMeta

describe('exports redact secrets', () => {
  const messages: any[] = [
    { role: 'user', content: `my key is ${OPENAI}` },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'Bash', input: { command: `curl -H "Authorization: Bearer ${GITHUB}" x` } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'Bash', output: { type: 'text', value: `AWS_ACCESS_KEY_ID=${AWS}` } }] },
  ]
  it('Markdown and JSON exports hide keys; JSON stays valid', () => {
    const md = exportSession(meta, messages, 'markdown').content
    const json = exportSession(meta, messages, 'json').content
    for (const out of [md, json]) for (const k of [OPENAI, GITHUB, AWS]) expect(out).not.toContain(k)
    expect(md).toContain(REDACTED)
    const parsed = JSON.parse(json)
    expect(parsed.messages[0].content).toBe(`my key is ${REDACTED}`)
  })
  it('reports how many secrets each export hid (BL-097b)', () => {
    const md = exportSession(meta, messages, 'markdown')
    const json = exportSession(meta, messages, 'json')
    expect(md.redacted).toBe(md.content.split(REDACTED).length - 1)
    expect(md.redacted).toBeGreaterThanOrEqual(3)
    expect(json.redacted).toBeGreaterThanOrEqual(3)
    // a marker already in the transcript (tool output redacted at run time) is not counted again
    const pre: any[] = [{ role: 'user', content: `old ${REDACTED} marker` }]
    expect(exportSession(meta, pre, 'markdown').redacted).toBe(0)
    expect(exportSession(meta, messages, 'markdown', new Date(), { redact: false }).redacted).toBe(0)
  })
  it('redact: false keeps the raw text', () => {
    expect(exportSession(meta, messages, 'markdown', new Date(), { redact: false }).content).toContain(OPENAI)
  })
})

describe('hook log redacts secrets', () => {
  it('stdout/stderr of a hook run are redacted before they hit the log', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-secrets-'))
    const logFile = path.join(dir, 'hooks.jsonl')
    const hooks = new HookRunner(
      { PreToolUse: [{ hooks: [{ type: 'command', command: `echo token ${GITHUB} >&2; exit 1` }] }] },
      { cwd: dir, sessionId: 's1', logFile },
    )
    await hooks.run('PreToolUse', { tool_name: 'Bash', tool_input: {}, tool_use_id: 't' }, { subject: 'Bash' })
    const raw = fs.readFileSync(logFile, 'utf8')
    expect(raw).not.toContain(GITHUB)
    expect(raw).toContain(REDACTED)
    expect(readHookLog(logFile)).toHaveLength(1)
  })
})
