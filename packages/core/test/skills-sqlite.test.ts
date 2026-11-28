import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createSession,
  defaultSkillDirs,
  JsonlSessionStore,
  loadSkills,
  openSessionStore,
  ScriptedMockModel,
  SqliteSessionStore,
  type AgentEvent,
} from '../src'

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))

function skill(root: string, dir: string, fm: string, body = '# Steps\nDo the thing.') {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  fs.writeFileSync(path.join(root, dir, 'SKILL.md'), `---\n${fm}\n---\n${body}\n`)
}

describe('skills', () => {
  it('discovers project, user and ~/.claude skills; project wins on name clash', () => {
    const home = tmp('sk-home-')
    const cwd = tmp('sk-cwd-')
    skill(path.join(cwd, '.ode', 'skills'), 'report', 'name: stock-report\ndescription: Project version')
    skill(path.join(home, '.ode', 'skills'), 'report', 'name: stock-report\ndescription: User version')
    skill(path.join(home, '.claude', 'skills'), 'pdf', 'name: pdf\ndescription: "Work with PDFs:\n  merge, split"')
    skill(path.join(home, '.claude', 'skills'), 'noname', 'description: falls back to the folder name')
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'empty'))
    const skills = loadSkills(defaultSkillDirs(cwd, home, { builtin: false }))
    expect(skills.map((s) => [s.name, s.description])).toEqual([
      ['stock-report', 'Project version'],
      ['noname', 'falls back to the folder name'],
      ['pdf', 'Work with PDFs: merge, split'],
    ])
  })

  it('lists only names + descriptions and loads the body on demand with the Skill tool', async () => {
    const root = tmp('sk-')
    skill(root, 'stock-report', 'name: stock-report\ndescription: Format for stock reports', '# Stock report\nUse a table with SKU | Stock | Action.\nSECRET-BODY-MARKER')
    fs.writeFileSync(path.join(root, 'stock-report', 'template.md'), '| SKU |')
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'Skill', input: { name: 'stock-report' } }] },
      { toolCalls: [{ name: 'Skill', input: { name: 'stock' } }] },
      { text: 'ok' },
    ])
    const s = createSession({ model, cwd: root, skillDirs: [root] })
    expect(s.tools.get('Skill')).toBeDefined()
    expect(s.system.text).toContain('- stock-report: Format for stock reports')
    expect(s.system.text).not.toContain('SECRET-BODY-MARKER')
    expect(s.system.text).not.toContain('SKILL.md')
    const events: AgentEvent[] = []
    for await (const e of s.send('make a stock report')) events.push(e)
    expect(events.some((e) => e.type === 'permission.request')).toBe(false)
    const [ok, miss] = events.filter((e) => e.type === 'tool.result') as any[]
    expect(ok.output).toContain('SECRET-BODY-MARKER')
    expect(ok.output).not.toContain('description:')
    expect(ok.output).toContain('- template.md')
    expect(miss.isError).toBe(true)
    expect(miss.output).toContain('Did you mean: stock-report')
  })

  it('has no Skill tool without skills', () => {
    const s = createSession({ model: new ScriptedMockModel([]), cwd: os.tmpdir(), skillDirs: [] })
    expect(s.tools.get('Skill')).toBeUndefined()
  })
})

describe('SqliteSessionStore', () => {
  const user = (t: string) => ({ role: 'user' as const, content: t })
  it('creates, appends, lists newest first, updates, searches and deletes', async () => {
    const file = path.join(tmp('db-'), 'sessions.db')
    const st = new SqliteSessionStore(file)
    st.create({ id: 'a', cwd: '/proj/shop', model: 'mock/m', createdAt: '2026-01-01T00:00:00.000Z' })
    st.create({ id: 'b', cwd: '/proj/other', model: 'mock/m', createdAt: '2026-01-02T00:00:00.000Z', title: '修复购物车折扣' })
    st.append('a', user('the 100% discount_code bug'), { role: 'assistant', content: [{ type: 'text', text: 'Found it in cart.js' }, { type: 'tool-call', toolCallId: 't', toolName: 'Read', input: { file_path: 'src/cart.js' } }] } as any)
    expect(st.get('a')!.messages).toHaveLength(2)
    expect(st.get('a')!.messages[1]).toMatchObject({ role: 'assistant' })
    expect(st.list().map((m) => m.id)).toEqual(['a', 'b'])
    expect(st.list()[0].messageCount).toBe(2)
    st.updateMeta('a', { title: 'Cart bug', mode: 'auto' })
    expect(st.get('a')!.meta).toMatchObject({ title: 'Cart bug', mode: 'auto', cwd: '/proj/shop' })
    expect(st.search('CART.JS').map((h) => h.id)).toEqual(['a'])
    expect(st.search('cart.js')[0].snippet).toContain('cart.js')
    expect(st.search('100%').map((h) => h.id)).toEqual(['a'])
    expect(st.search('%').map((h) => h.id)).toEqual(['a'])
    expect(st.search('_code').map((h) => h.id)).toEqual(['a'])
    expect(st.search('折扣').map((h) => h.id)).toEqual(['b'])
    expect(st.search('other').map((h) => h.id)).toEqual(['b'])
    expect(st.search('zzz')).toEqual([])
    expect(st.delete('a')).toBe(true)
    expect(st.delete('a')).toBe(false)
    expect(st.get('a')).toBeUndefined()
    expect((st.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n).toBe(0)
    st.close()
    // durable across reopen
    const again = new SqliteSessionStore(file)
    expect(again.list().map((m) => m.id)).toEqual(['b'])
    again.close()
  })

  it('backs a session that can be resumed by a fresh process', async () => {
    const dir = tmp('db-resume-')
    const file = path.join(dir, 'sessions.db')
    const s1 = createSession({ model: new ScriptedMockModel([{ text: 'first answer' }]), cwd: dir, skillDirs: [], store: new SqliteSessionStore(file) })
    for await (const _ of s1.send('remember 42')) {
    }
    const model = new ScriptedMockModel({ turns: [[{ text: 'second' }], [{ text: 'resumed' }]] } as any)
    const s2 = createSession({ model, cwd: dir, skillDirs: [], store: new SqliteSessionStore(file), sessionId: s1.id })
    expect(s2.messages().map((m) => m.role)).toEqual(['user', 'assistant'])
    for await (const _ of s2.send('what number?')) {
    }
    expect(JSON.stringify(model.calls[0].prompt)).toContain('remember 42')
    expect(new SqliteSessionStore(file).get(s1.id)!.messages).toHaveLength(4)
  })

  it('imports JSONL sessions once, keeping order, meta and timestamps', async () => {
    const home = tmp('db-home-')
    const legacy = path.join(home, '.ode', 'sessions')
    const js = new JsonlSessionStore(legacy)
    const s = createSession({ model: new ScriptedMockModel([{ text: 'old reply' }]), cwd: home, skillDirs: [], store: js })
    for await (const _ of s.send('an old jsonl question')) {
    }
    js.updateMeta(s.id, { title: 'Old session', mode: 'plan' })
    fs.writeFileSync(path.join(legacy, 'broken.jsonl'), '{not json\n')
    const { store, migration } = openSessionStore({ home })
    expect(migration.imported).toEqual([s.id])
    expect(migration.failed).toHaveLength(1)
    const got = store.get(s.id)!
    expect(got.meta).toMatchObject({ title: 'Old session', mode: 'plan', cwd: home })
    expect(got.messages).toEqual(js.get(s.id)!.messages)
    expect(store.search('jsonl question').map((h) => h.id)).toEqual([s.id])
    store.close()
    const second = openSessionStore({ home })
    expect(second.migration.imported).toEqual([])
    expect(second.migration.skipped).toBe(1)
    expect(fs.existsSync(path.join(home, '.ode', 'sessions.db'))).toBe(true)
    expect(fs.statSync(path.join(home, '.ode', 'sessions.db')).mode & 0o077).toBe(0)
    second.store.close()
  })

  it('titles untitled imported sessions from their first user message', async () => {
    const home = tmp('db-title-')
    const js = new JsonlSessionStore(path.join(home, '.ode', 'sessions'))
    const s = createSession({ model: new ScriptedMockModel([{ text: 'ok' }]), cwd: home, skillDirs: [], store: js })
    for await (const _ of s.send('Fix the failing\ncart tests please')) {
    }
    const empty = { id: 'empty-session', cwd: home, model: 'mock/x', createdAt: new Date().toISOString() }
    js.create(empty)
    const { store } = openSessionStore({ home })
    expect(store.get(s.id)!.meta.title).toBe('Fix the failing cart tests please')
    expect(store.get(empty.id)!.meta.title).toBeUndefined()
    store.close()
  })

  it('JsonlSessionStore still supports delete and search', () => {
    const js = new JsonlSessionStore(tmp('jl-'))
    js.create({ id: 'x', cwd: '/c', model: 'm', createdAt: new Date().toISOString() })
    js.append('x', user('needle here'))
    expect(js.search('NEEDLE')[0]).toMatchObject({ id: 'x', snippet: 'needle here' })
    expect(js.delete('x')).toBe(true)
    expect(js.list()).toEqual([])
  })
})
