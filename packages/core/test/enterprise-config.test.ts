import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyEnterprisePolicy, cleanPolicyFile, currentEgressMatcher, dataCipher, defaultPolicy, enterpriseSandboxSettings, loadEnterprisePolicy, managedPolicyPath, saveUserPolicy, setDataCipher, uninstallEgressGuard } from '../src/enterprise'

let dir: string
let env: NodeJS.ProcessEnv
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-policy-'))
  env = { ODE_HOME: path.join(dir, 'home'), ODE_MANAGED_POLICY: path.join(dir, 'managed', 'policy.json') }
})
afterEach(() => {
  uninstallEgressGuard()
  setDataCipher(undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})
const write = (f: string, v: unknown) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, JSON.stringify(v)))

describe('enterprise policy', () => {
  it('defaults: personal mode is open with redaction off, storage encrypted', () => {
    const p = loadEnterprisePolicy({ env })
    expect(p.enabled).toBe(false)
    expect(p.egress.mode).toBe('open')
    expect(p.redaction.enabled).toBe(false)
    expect(p.storage.encrypt).toBe(true)
    expect(p.sources).toEqual([])
  })

  it('enterprise mode turns on the allowlist and redaction by default (file or ODE_ENTERPRISE=1)', () => {
    write(path.join(env.ODE_HOME!, 'enterprise.json'), { enabled: true, egress: { allow: ['llm.corp.example'] }, redaction: { terms: ['Zephyr'] } })
    const p = loadEnterprisePolicy({ env })
    expect(p.enabled).toBe(true)
    expect(p.egress).toMatchObject({ mode: 'allowlist', allow: ['llm.corp.example'], allowPrivateNetworks: true })
    expect(p.redaction).toMatchObject({ enabled: true, terms: ['Zephyr'] })
    expect(loadEnterprisePolicy({ env: { ...env, ODE_HOME: path.join(dir, 'none'), ODE_ENTERPRISE: '1' } }).egress.mode).toBe('allowlist')
  })

  it('the managed file wins and locks its fields', () => {
    write(path.join(env.ODE_HOME!, 'enterprise.json'), { enabled: false, egress: { mode: 'open', allow: ['x.example'] }, redaction: { enabled: false } })
    write(env.ODE_MANAGED_POLICY!, { enabled: true, egress: { mode: 'allowlist', allowModelHosts: false }, redaction: { enabled: true, internalDomains: ['*.Corp.Example'] } })
    const p = loadEnterprisePolicy({ env })
    expect(p.enabled).toBe(true)
    expect(p.egress.mode).toBe('allowlist')
    expect(p.egress.allow).toEqual(['x.example']) // not locked: the user's list still counts
    expect(p.egress.allowModelHosts).toBe(false)
    expect(p.redaction.enabled).toBe(true)
    expect(p.redaction.internalDomains).toEqual(['corp.example'])
    expect(p.locked).toEqual(expect.arrayContaining(['enabled', 'egress.mode', 'egress.allowModelHosts', 'redaction.enabled']))
    expect(p.sources).toHaveLength(2)
    // saving from the settings page drops locked fields
    const f = saveUserPolicy({ ...p, egress: { ...p.egress, mode: 'open' } }, { env, locked: p.locked })
    const saved = JSON.parse(fs.readFileSync(f, 'utf8'))
    expect(saved.enabled).toBeUndefined()
    expect(saved.egress.mode).toBeUndefined()
    expect(saved.egress.allow).toEqual(['x.example'])
  })

  it('a dictionary file next to the policy adds terms', () => {
    write(path.join(env.ODE_HOME!, 'enterprise.json'), { enabled: true })
    fs.writeFileSync(path.join(env.ODE_HOME!, 'redaction-terms.txt'), '# customers\nZephyr Ltd\n\n星河科技  # code name\n')
    expect(loadEnterprisePolicy({ env }).redaction.terms).toEqual(['Zephyr Ltd', '星河科技'])
  })

  it('ignores invalid values and reports broken JSON', () => {
    expect(cleanPolicyFile({ enabled: 'yes', egress: { mode: 'closed', allow: [1, ' a.example ', 'a.example'] }, redaction: { kinds: ['email', 'nope'] } })).toEqual({ 'egress.allow': ['a.example'], 'redaction.kinds': ['email'] })
    fs.mkdirSync(env.ODE_HOME!, { recursive: true })
    fs.writeFileSync(path.join(env.ODE_HOME!, 'enterprise.json'), '{ nope')
    expect(() => loadEnterprisePolicy({ env })).toThrow(/Invalid enterprise policy/)
  })

  it('managed path per platform', () => {
    expect(managedPolicyPath({}, 'linux')).toBe('/etc/ode-agent/policy.json')
    expect(managedPolicyPath({}, 'darwin')).toBe('/Library/Application Support/OdeAgent/policy.json')
    expect(managedPolicyPath({ ProgramData: 'D:\\PD' }, 'win32')).toContain('OdeAgent')
  })
})

describe('applyEnterprisePolicy', () => {
  it('installs the guard, the data key and the redactor; open mode installs nothing', () => {
    const p = { ...defaultPolicy(true), egress: { ...defaultPolicy(true).egress, allow: [] } }
    const rt = applyEnterprisePolicy({ policy: p, dataDir: path.join(dir, 'data'), modelUrls: ['https://api.model.example/v1'], env: {} })
    expect(currentEgressMatcher()?.check('api.model.example', 443).allowed).toBe(true)
    expect(currentEgressMatcher()?.check('other.example', 443).allowed).toBe(false)
    rt.setModelUrls(['https://other.example/v1'])
    expect(currentEgressMatcher()?.check('other.example', 443).allowed).toBe(true)
    expect(rt.storage).toMatchObject({ state: 'on', source: 'file-plain' })
    expect(dataCipher()).toBeDefined()
    expect(rt.redactor).toBeDefined()
    expect(rt.sessionDefaults()).toEqual({ outboundGate: true, sandboxNetwork: false })
    const model = { specificationVersion: 'v4', provider: 'x', modelId: 'y', supportedUrls: {}, doGenerate: async () => ({}), doStream: async () => ({}) }
    expect(rt.wrapModel(model, 'https://api.model.example/v1')).not.toBe(model)

    const off = applyEnterprisePolicy({ policy: { ...defaultPolicy(false), storage: { encrypt: false } }, dataDir: path.join(dir, 'data2'), env: {} })
    expect(currentEgressMatcher()).toBeUndefined()
    expect(dataCipher()).toBeUndefined()
    expect(off.wrapModel(model)).toBe(model)
  })

  it('skipForLocalModels leaves local endpoints unwrapped', () => {
    const p = defaultPolicy(true)
    p.redaction.skipForLocalModels = true
    const rt = applyEnterprisePolicy({ policy: p, dataDir: dir, env: { ODE_DATA_KEY: crypto.randomBytes(32).toString('hex') } })
    const model = { specificationVersion: 'v4' }
    expect(rt.wrapModel(model, 'http://127.0.0.1:11434/v1')).toBe(model)
    expect(rt.storage).toMatchObject({ state: 'on', source: 'env' })
  })

  it('enterprise sandbox default: workspace-write, no network; explicit user settings win', () => {
    expect(enterpriseSandboxSettings(undefined, { enabled: true })).toEqual({ mode: 'workspace-write', network: false })
    expect(enterpriseSandboxSettings({ mode: 'read-only', network: true }, { enabled: true })).toEqual({ mode: 'read-only', network: true })
    expect(enterpriseSandboxSettings(undefined, { enabled: false })).toBeUndefined()
  })
})
