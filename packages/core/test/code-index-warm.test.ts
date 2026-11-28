import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoMap, clearRepoMapCache, repoMapMemory } from '../src/codeintel/repo-map'
import { configureRepoMapCache, flushRepoMapCache } from '../src/codeintel/disk-cache'
import { codeIndexStatus, codeIndexWarming, codeIndexWarmOff, warmCodeIndex } from '../src/codeintel/index-status'
import * as core from '../src'

let dir: string
const repo = (root: string, n = 3) => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(root, 'src', `m${i}.ts`), `import { f${(i + 1) % n} } from './m${(i + 1) % n}'\nexport function f${i}(x: number) { return x + ${i} }\n`)
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codewarm-')))
  configureRepoMapCache({ dir: null })
  clearRepoMapCache()
})
afterEach(async () => {
  await codeIndexWarming(dir)
  await flushRepoMapCache()
  clearRepoMapCache()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('code index warm-up on project open (BL-MODE-6)', () => {
  it('starts one background build, reports running, then ready with the file count', async () => {
    repo(dir)
    expect(repoMapMemory(dir)).toBeUndefined()
    const first = warmCodeIndex(dir, { home: os.tmpdir() })
    expect(first).toEqual({ root: dir, state: 'started' })
    expect(warmCodeIndex(dir, { home: os.tmpdir() }).state).toBe('running')
    expect((await codeIndexStatus(dir)).warming).toBe(true)
    await codeIndexWarming(dir)
    const ready = warmCodeIndex(dir, { home: os.tmpdir() })
    expect(ready.state).toBe('ready')
    expect(ready.files).toBe(3)
    expect(typeof ready.ms).toBe('number')
    const st = await codeIndexStatus(dir)
    expect(st.warming).toBe(false)
    expect(st.memory).toMatchObject({ loaded: true, files: 3 })
  })

  it('makes the first RepoMap call reuse the loaded index (no new parse)', async () => {
    repo(dir, 40)
    warmCodeIndex(dir, { home: os.tmpdir() })
    await codeIndexWarming(dir)
    const map = await buildRepoMap(dir)
    expect(map.files.length).toBe(40)
    expect(map.parsed).toBe(0)
  })

  it('a RepoMap call made while the warm-up runs waits for it instead of parsing every file again', async () => {
    repo(dir, 60)
    expect(warmCodeIndex(dir, { home: os.tmpdir() }).state).toBe('started')
    const map = await buildRepoMap(dir)
    expect(map.files.length).toBe(60)
    expect(map.parsed).toBe(0)
  })

  it('does nothing when switched off, for the home folder, a drive root or a missing folder', () => {
    repo(dir)
    expect(warmCodeIndex(dir, { env: { ODE_CODE_INDEX_WARM: '0' } }).state).toBe('off')
    expect(codeIndexWarmOff({ ODE_CODE_INDEX_WARM: 'off' })).toBe(true)
    expect(codeIndexWarmOff({})).toBe(false)
    expect(warmCodeIndex(dir, { home: dir })).toEqual({ root: dir, state: 'skipped', reason: 'home' })
    expect(warmCodeIndex(path.parse(dir).root, { home: dir })).toMatchObject({ state: 'skipped', reason: 'root' })
    expect(warmCodeIndex(path.join(dir, 'nope'), { home: os.tmpdir() })).toMatchObject({ state: 'skipped', reason: 'missing' })
    expect(codeIndexWarming(dir)).toBeUndefined()
    expect(repoMapMemory(dir)).toBeUndefined()
  })

  it('a failed build only clears the running mark (the first tool call will build and report it)', async () => {
    repo(dir)
    const r = warmCodeIndex(dir, { home: os.tmpdir(), listFiles: async () => { throw new Error('boom') } })
    expect(r.state).toBe('started')
    await codeIndexWarming(dir)
    expect(codeIndexWarming(dir)).toBeUndefined()
    expect(repoMapMemory(dir)).toBeUndefined()
  })

  it('is exported from @ode/core with the coding model preset', () => {
    expect(typeof core.warmCodeIndex).toBe('function')
    expect(core.codingModelOf('deepseek', ['deepseek-flash', 'deepseek-v4-pro'])).toBe('deepseek-v4-pro')
    expect(core.codingModelOf('deepseek', ['deepseek-flash'])).toBeUndefined()
    expect(core.codingModelOf('conn:x', ['qwen3-max', 'qwen3-coder-plus'])).toBe('qwen3-coder-plus')
    expect(core.codingModelOf('conn:x', ['gpt-5.1-codex', 'gpt-5.1'])).toBe('gpt-5.1-codex')
    expect(core.codingModelOf('conn:x', ['Qwen3.8-Flash-Next'])).toBeUndefined()
    expect(core.CODING_MODELS.anthropic).toBe(core.DEFAULT_MODELS.anthropic)
  })
})
