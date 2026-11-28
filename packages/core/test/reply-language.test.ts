import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildSystemPrompt,
  cleanReplyLanguage,
  createSession,
  loadSettings,
  localeFromEnv,
  normalizeLocale,
  replyLanguageName,
  replyLanguagePrompt,
  resolveReplyLanguage,
  saveReplyLanguage,
  ScriptedMockModel,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-proj-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
})

describe('BL-112 reply language: locales', () => {
  it('normalizes browser and POSIX locales', () => {
    expect(normalizeLocale('zh-CN')).toBe('zh-CN')
    expect(normalizeLocale('zh_CN.UTF-8')).toBe('zh-CN')
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN')
    expect(normalizeLocale('zh')).toBe('zh-CN')
    expect(normalizeLocale('zh-Hant')).toBe('zh-TW')
    expect(normalizeLocale('zh_TW.UTF-8')).toBe('zh-TW')
    expect(normalizeLocale('zh-HK')).toBe('zh-TW')
    expect(normalizeLocale('en-US')).toBe('en')
    expect(normalizeLocale('en_GB.UTF-8')).toBe('en')
    expect(normalizeLocale('ja_JP.eucJP')).toBe('ja')
    expect(normalizeLocale('pt-BR')).toBe('pt')
    for (const bad of ['C', 'POSIX', 'C.UTF-8', '', '  ', 'hello world', 'english', 42, null, undefined]) expect(normalizeLocale(bad)).toBeUndefined()
  })

  it('reads LC_ALL, then LC_MESSAGES, then LANG', () => {
    expect(localeFromEnv({ LANG: 'zh_CN.UTF-8' })).toBe('zh-CN')
    expect(localeFromEnv({ LANG: 'zh_CN.UTF-8', LC_MESSAGES: 'en_US.UTF-8' })).toBe('en')
    expect(localeFromEnv({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'en_US.UTF-8', LC_ALL: 'ja_JP.UTF-8' })).toBe('ja')
    expect(localeFromEnv({ LANG: 'C.UTF-8' })).toBeUndefined()
    expect(localeFromEnv({ LC_ALL: '', LANG: 'zh_TW.UTF-8' })).toBe('zh-TW')
    expect(localeFromEnv({})).toBeUndefined()
  })

  it('cleans setting values', () => {
    expect(cleanReplyLanguage('AUTO')).toBe('auto')
    expect(cleanReplyLanguage(' match ')).toBe('match')
    expect(cleanReplyLanguage('zh_CN')).toBe('zh-CN')
    expect(cleanReplyLanguage('fr-FR')).toBe('fr')
    expect(cleanReplyLanguage('chinese please')).toBeUndefined()
    expect(cleanReplyLanguage(true)).toBeUndefined()
  })

  it('resolves: auto follows a non-English interface, match adds nothing, a tag pins', () => {
    expect(resolveReplyLanguage(undefined, 'zh-CN')).toEqual({ tag: 'zh-CN', source: 'ui' })
    expect(resolveReplyLanguage('auto', 'zh_CN.UTF-8')).toEqual({ tag: 'zh-CN', source: 'ui' })
    expect(resolveReplyLanguage('auto', 'en-US')).toBeUndefined()
    expect(resolveReplyLanguage('auto', undefined)).toBeUndefined()
    expect(resolveReplyLanguage('match', 'zh-CN')).toBeUndefined()
    expect(resolveReplyLanguage('en', 'zh-CN')).toEqual({ tag: 'en', source: 'setting' })
    expect(resolveReplyLanguage('zh-CN', 'en', 'flag')).toEqual({ tag: 'zh-CN', source: 'flag' })
    expect(resolveReplyLanguage('nonsense value', 'zh-CN')).toEqual({ tag: 'zh-CN', source: 'ui' })
  })

  it('names languages and writes a prompt that keeps code and the project language as they are', () => {
    expect(replyLanguageName('zh-CN')).toContain('简体中文')
    expect(replyLanguageName('xx')).toBe('xx')
    const ui = replyLanguagePrompt({ tag: 'zh-CN', source: 'ui' })
    expect(ui).toMatch(/^Language: The user's interface is in Simplified Chinese/)
    expect(ui).toContain('unless the user writes to you in another language')
    expect(ui).toMatch(/Keep code, identifiers, file paths, commands/)
    expect(ui).toMatch(/commit messages in the language the project already uses/)
    const pinned = replyLanguagePrompt({ tag: 'en', source: 'setting' })
    expect(pinned).toContain('The user asked for replies in English')
    expect(pinned).not.toContain('writes to you in another language')
  })
})

describe('BL-112 reply language: prompt and sessions', () => {
  const model = () => new ScriptedMockModel({ turns: [] })
  it('the system prompt carries the paragraph only when a language is set', () => {
    const off = buildSystemPrompt({ cwd: proj, mode: 'default', tools: [], home, skills: [] })
    expect(off.text).not.toContain('Language:')
    const on = buildSystemPrompt({ cwd: proj, mode: 'default', tools: [], home, skills: [], replyLanguage: { tag: 'zh-CN', source: 'ui' } })
    expect(on.text).toContain(replyLanguagePrompt({ tag: 'zh-CN', source: 'ui' }))
    expect(on.text.indexOf('Language:')).toBeLessThan(on.text.indexOf('<env>'))
  })

  it('sessions pass it through; sub-agents never get it', () => {
    const l = { tag: 'zh-CN', source: 'ui' as const }
    expect(createSession({ model: model(), cwd: proj, home, skillDirs: [], replyLanguage: l }).system.text).toContain('Language: The user')
    expect(createSession({ model: model(), cwd: proj, home, skillDirs: [] }).system.text).not.toContain('Language: The user')
    expect(createSession({ model: model(), cwd: proj, home, skillDirs: [], replyLanguage: l, agentPreamble: 'You are a sub-agent.' }).system.text).not.toContain('Language: The user')
  })

  it('setReplyLanguage rebuilds the prompt only when it changes', () => {
    const s = createSession({ model: model(), cwd: proj, home, skillDirs: [] })
    const before = s.system
    s.setReplyLanguage(undefined)
    expect(s.system).toBe(before)
    s.setReplyLanguage({ tag: 'ja', source: 'setting' })
    expect(s.replyLanguage).toEqual({ tag: 'ja', source: 'setting' })
    expect(s.system.text).toContain('The user asked for replies in Japanese')
    const ja = s.system
    s.setReplyLanguage({ tag: 'ja', source: 'setting' })
    expect(s.system).toBe(ja)
    s.setReplyLanguage(undefined)
    expect(s.system.text).not.toContain('Language: The user')
  })
})

describe('BL-112 reply language: settings', () => {
  it('merges replyLanguage (project over user) and drops bad values', () => {
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ replyLanguage: 'zh_CN' }))
    expect(loadSettings(proj, home).replyLanguage).toBe('zh-CN')
    fs.mkdirSync(path.join(proj, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ replyLanguage: 'en' }))
    expect(loadSettings(proj, home).replyLanguage).toBe('en')
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ replyLanguage: 'gibberish words' }))
    expect(loadSettings(proj, home).replyLanguage).toBe('zh-CN')
  })

  it('saves to a settings file, keeping other keys; auto / null remove the key', () => {
    const f = path.join(home, '.ode', 'settings.json')
    expect(saveReplyLanguage(f, 'zh_CN.UTF-8')).toBe('zh-CN')
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ replyLanguage: 'zh-CN' })
    fs.writeFileSync(f, JSON.stringify({ model: 'x', replyLanguage: 'en' }))
    expect(saveReplyLanguage(f, 'match')).toBe('match')
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ model: 'x', replyLanguage: 'match' })
    saveReplyLanguage(f, null)
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ model: 'x' })
    expect(() => saveReplyLanguage(f, 'not a language')).toThrow(/replyLanguage must be/)
    fs.writeFileSync(f, '[1]')
    expect(() => saveReplyLanguage(f, 'en')).toThrow(/not a JSON object/)
  })
})
