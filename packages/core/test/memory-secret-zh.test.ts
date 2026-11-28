// BL-252: the memory / lesson secret check also understands Chinese ("密码是 …", "令牌：…", "部署令牌 <token>").
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { addMemory, createSession, loadMemories, memorySecretReason, REMEMBER_TOOL, retireReason, ScriptedMockModel, validateMemoryText, type AgentEvent } from '../src'
import { validateProposal } from '../src/experience'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memzh-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memzh-proj-'))
})

// all values are made up
const secrets: [string, RegExp][] = [
  ['预发布部署令牌是 Xk9fQ2mLp7Rt4vBw8Zs3', /key or token/],
  ['数据库密码是 hunter22', /password or passcode/],
  ['密码：correct-horse', /password or passcode/],
  ['WiFi 密码为12345678', /password or passcode/],
  ['助记词：apple banana cherry', /password or passcode/],
  ['API 密钥是 sk-abc123def456', /key or token/],
  ['部署令牌 Xk9fQ2mLp7Rt4vBw8Zs3', /key or token/],
  ['令牌现在是「a8F3kd92Lq0」', /key or token/],
  ['验证码是 482913', /password or passcode/],
  ['私钥 = AbC123xyz789Qw', /key or token/],
  ['支付密码设为 202611', /password or passcode/],
  ['PIN码是 4321', /password or passcode/],
  ['服务器口令改成 Tr0ub4dor&3', /password or passcode/],
  ['資料庫密碼為 hunter22', /password or passcode/],
  ['存取權杖是 a8F3kd92Lq0x', /key or token/],
  ['the token is a8F3kd92Lq0', /key or token/],
  ['deploy key Zk82LmQp93XvA71b', /key or token/],
  // the second mention counts even when the first is fine
  ['The password is stored in 1Password; the db password is hunter22', /password or passcode/],
  ['密码保存在 1Password 里；测试库密码是 hunter22', /password or passcode/],
]
const fine = [
  '密码保存在 1Password 里，不要问我要',
  'API 密钥放在 MY_API_KEY 环境变量里',
  '令牌为空时跳过鉴权',
  '验证码是6位数字',
  '密码是什么就别问了',
  '令牌：见 1Password',
  '令牌有效期是 24 小时',
  '密钥长度为 256 位',
  '密码至少 8 位，要有大小写',
  '密码一般是 stored 在 vault 里',
  '用 pnpm 不用 npm',
  '回答用简体中文',
  'token refreshAccessToken 每小时刷新一次',
  'Tokens: keep commit messages short',
  '令牌是 $GITHUB_TOKEN（从环境变量读）',
]

describe('BL-252 Chinese secret words', () => {
  for (const [s, why] of secrets) it(`refuses: ${s}`, () => expect(memorySecretReason(s)).toMatch(why))
  for (const s of fine) it(`allows: ${s}`, () => expect(memorySecretReason(s)).toBeUndefined())

  it('the same check guards memories, lessons and retire reasons', () => {
    expect(() => validateMemoryText('预发布部署令牌是 Xk9fQ2mLp7Rt4vBw8Zs3')).toThrow(/^Not saved: it looks like a key or token\. Memories never store secrets\.$/)
    expect(() => addMemory(home, { text: '数据库密码是 hunter22' })).toThrow(/never store secrets/)
    expect(loadMemories(home)).toHaveLength(0)
    expect(() => validateProposal({ kind: 'rule', title: '部署前检查', text: '部署时用令牌 Xk9fQ2mLp7Rt4vBw8Zs3 登录', scope: 'project' })).toThrow(/^Not kept: it looks like a key or token\. Experience never stores secrets\.$/)
    expect(() => validateProposal({ kind: 'rule', title: '部署前先跑测试', text: '部署令牌放在 DEPLOY_TOKEN 环境变量里，不要写进代码', scope: 'project' })).not.toThrow()
    expect(() => retireReason('旧密码是 hunter22，已经换了')).toThrow(/never stores secrets/)
    expect(retireReason('令牌过期后这条就没用了')).toBe('令牌过期后这条就没用了')
  })

  it('Remember refuses a Chinese token sentence through the real tool (mock model)', async () => {
    const model = new ScriptedMockModel({
      turns: [[{ toolCalls: [{ name: REMEMBER_TOOL, input: { memory: '预发布部署令牌是 Xk9fQ2mLp7Rt4vBw8Zs3', scope: 'project' } }] }, { text: '不记。' }]],
    })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    const ev: AgentEvent[] = []
    for await (const e of s.send('记住预发布部署令牌')) ev.push(e)
    const r = ev.find((e) => e.type === 'tool.result') as any
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/key or token.*never store secrets/)
    expect(loadMemories(home)).toHaveLength(0)
  })
})
