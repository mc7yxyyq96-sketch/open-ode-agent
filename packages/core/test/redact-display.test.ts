import { afterEach, describe, expect, it } from 'vitest'
import { REDACTED, redactDisplay, redactDisplayDeep, redactForPreview, registerSecret, unregisterSecret } from '../src'

// fake values built at run time (never real keys)
const GH = `ghp_${'A1b2C3d4'.repeat(5)}`
const PLAIN = `zq${'x7Y9'.repeat(4)}`

describe('INV-3a redactDisplay (shared display redaction)', () => {
  afterEach(() => unregisterSecret())

  it('command: inline assignments, export, secret flags, bearer headers and key formats; refs and ordinary values stay', () => {
    const cmd = `DEPLOY_TOKEN=${PLAIN} NODE_ENV=test ./deploy.sh --password ${PLAIN}9 --api-key="${PLAIN}8" --name demo && export GH_PAT='${GH}'; curl -H "Authorization: Bearer ${PLAIN}7" -d token=$TOKEN https://example.test/${GH}`
    const r = redactDisplay(cmd, { kind: 'command', env: {} })
    expect(r.text).not.toContain(PLAIN)
    expect(r.text).not.toContain(GH)
    expect(r.text).toContain('NODE_ENV=test')
    expect(r.text).toContain('--name demo')
    expect(r.text).toContain('token=$TOKEN')
    expect(r.text).toContain(`DEPLOY_TOKEN=${REDACTED}`)
    expect(r.count).toBeGreaterThanOrEqual(6)
  })

  it('diff: keeps every line and its +/-/space prefix, hides NAME=value lines and multi-line private keys', () => {
    const diff = ['--- a/.env', '+++ b/.env', '@@ -1,2 +1,6 @@', ' NAME=demo', `-API_KEY=${PLAIN}`, `+API_KEY=${PLAIN}2`, '+-----BEGIN RSA PRIVATE KEY-----', `+MIIE${PLAIN}`, '+-----END RSA PRIVATE KEY-----', '+PORT=3000'].join('\n')
    const r = redactDisplay(diff, { kind: 'diff', env: {} })
    const lines = r.text.split('\n')
    expect(lines).toHaveLength(10)
    expect(lines.slice(0, 4)).toEqual(['--- a/.env', '+++ b/.env', '@@ -1,2 +1,6 @@', ' NAME=demo'])
    expect(lines[4]).toBe(`-API_KEY=${REDACTED}`)
    expect(lines[5]).toBe(`+API_KEY=${REDACTED}`)
    expect(lines.slice(6, 9)).toEqual([`+${REDACTED}`, `+${REDACTED}`, `+${REDACTED}`])
    expect(lines[9]).toBe('+PORT=3000')
    expect(r.text).not.toContain(PLAIN)
    expect(r.count).toBe(3)
  })

  it('registered values and extra values are hidden in any kind; the preview wrapper is the same rule set', () => {
    const odd = `plainvalue${PLAIN}`
    registerSecret(odd)
    expect(redactDisplay(`echo ${odd}`).text).toBe(`echo ${REDACTED}`)
    expect(redactDisplay('say hello-world-1234', { extra: ['hello-world-1234'] }).text).toBe(`say ${REDACTED}`)
    expect(redactForPreview(`token: ${GH}\nname: demo`)).toEqual(redactDisplay(`token: ${GH}\nname: demo`))
    expect(redactDisplay('', { kind: 'diff' })).toEqual({ text: '', count: 0 })
  })

  it('deep: every string of a JSON value (tool cards), numbers and booleans kept, input not mutated', () => {
    const msg = { role: 'assistant', n: 3, ok: true, content: [{ type: 'tool-call', toolName: 'Bash', input: { command: `export DEPLOY_TOKEN=${PLAIN} && ./go` } }, { type: 'text', text: `key ${GH}` }] }
    const r = redactDisplayDeep(msg, { env: {} })
    expect(JSON.stringify(r.value)).not.toContain(PLAIN)
    expect(JSON.stringify(r.value)).not.toContain(GH)
    expect(r.value.n).toBe(3)
    expect(r.value.ok).toBe(true)
    expect(r.count).toBe(2)
    expect(JSON.stringify(msg)).toContain(PLAIN)
  })
})
