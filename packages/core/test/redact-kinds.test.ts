// INV-7j: the phone gateway redacts each string by the kind of content it is (as the desktop shows it): a command by
// command rules, a tool's output by output rules, a reply by key formats + registered values only — so ordinary code
// in a reply or a Read is left as written, and every fake key is still hidden.
import { afterEach, describe, expect, it } from 'vitest'
import { redactAs, redactOutput, redactReply, redactTyped, registerSecret, unregisterSecret } from '../src'

const FAKE = ['tk', 'live', 'Q7w9E2r4T6y8U0i1O3p5'].join('_') // no well-known format: only a name / flag gives it away
const GH = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
const VAULT = ['q9Zt4Lm2', 'Vx8Rw1Np7Kd3'].join('')
const pieces = (t: string) => Array.from({ length: t.length - 9 }, (_, i) => t.slice(i, i + 10))
const leaks = (v: unknown) => [FAKE, GH, VAULT].flatMap(pieces).filter((p) => JSON.stringify(v).includes(p))
const env = {}
afterEach(() => unregisterSecret())

describe('INV-7j: redaction by kind of content', () => {
  it('ordinary code and Markdown in a reply / a Read stay as written', () => {
    const code = "const token = getToken()\nconst key = 'budget'\nexport PORT=3000\nif (password === input) login({ user, password })\nsecret: string"
    expect(redactReply(code, { env })).toBe(code)
    expect(redactOutput(code, { env })).toBe(code)
    expect(redactTyped({ type: 'text.delta', text: code }, { env })).toEqual({ type: 'text.delta', text: code })
    expect(redactTyped({ type: 'tool.result', name: 'Read', output: code }, { env }).output).toBe(code)
    // the command rules (what the phone used for everything before) do change it
    expect(redactAs(code, 'command', { env })).not.toBe(code)
  })

  it('every fake key is hidden: commands, a command’s output, a Read of .env, a reply, an answer, a bot step', () => {
    registerSecret(VAULT)
    const events = [
      { type: 'tool.call', name: 'Bash', input: { command: `DEPLOY_TOKEN=${FAKE} ./go --password ${FAKE}` } },
      { type: 'tool.result', name: 'Bash', output: `ok token=${FAKE} ${VAULT}` },
      { type: 'tool.result', name: 'Read', output: `     1\tDEPLOY_TOKEN=${FAKE}\n     2\t"password": "${FAKE}"\n     3\tPORT=3000` },
      { type: 'text.delta', text: `used ${GH} and ${VAULT}` },
      { type: 'permission.request', name: 'Bash', input: { command: `echo ${VAULT}` }, preview: `$ API_TOKEN=${FAKE} echo hi` },
      { type: 'permission.request', name: 'Write', input: { file_path: '.env', content: `DEPLOY_TOKEN=${FAKE}` }, preview: `+DEPLOY_TOKEN=${FAKE}` },
      { type: 'question.result', reply: `--password ${FAKE}` },
      { steps: [{ tool: 'Bash', text: `$ STRIPE_SECRET=${FAKE} node x` }], activity: [{ tool: 'Bash', text: 'x', command: `X_TOKEN=${FAKE} y`, output: `X_TOKEN=${FAKE}` }] },
      { messages: [{ role: 'assistant', content: [{ type: 'tool-call', toolName: 'Bash', input: { command: `TOKEN=${FAKE} z` } }] }] },
    ]
    const out = redactTyped(events, { env })
    expect(leaks(out)).toEqual([])
    expect(JSON.stringify(out)).toContain('     3\\tPORT=3000') // the Read's other lines kept
  })
})
