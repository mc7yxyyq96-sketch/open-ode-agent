import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { readTool } from '../../../packages/core/src/tools/read'
import { editTool } from '../../../packages/core/src/tools/edit'
import { todoWriteTool } from '../../../packages/core/src/tools/todo'
import { bashOutputTool } from '../../../packages/core/src/tools/bash-jobs'
import { describeJob } from '../../../packages/core/src/tools/background'
import { truncate } from '../../../packages/core/src/tools/types'
import { diagCounts, localizeDiagHead, localizeJob, localizeToolOutput } from '../src/renderer/src/lib/core-text'
import { autoDiagnosticsOutcome } from '../src/renderer/src/lib/code-tools'

afterEach(() => _resetLocale({ pref: 'en' }))
const zh = () => _resetLocale({ pref: 'zh-CN' })
const run = async (tool: any, input: any, ctx: any) => (await tool.execute(tool.inputSchema.parse(input), ctx)).output as string

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-s10-'))
  fs.writeFileSync(path.join(dir, 'cart.js'), 'a\nb\nc\nd\ne\nf\n')
  fs.writeFileSync(path.join(dir, 'empty.js'), '')
  return { cwd: dir, readFiles: new Set<string>() }
}
const job = (over: Record<string, unknown>) => ({ id: 'bg-1', command: 'sleep 30', pid: 1, startedAt: '2026-10-30T10:00:00Z', status: 'running', ...over }) as any
const NOW = Date.parse('2026-10-30T10:02:05Z')

describe('BL-107b slice 10: more core tool text in the UI language', () => {
  it('leaves real core output byte-identical in English', async () => {
    const ctx = repo()
    const outs = [
      await run(readTool, { file_path: 'cart.js', limit: 2 }, ctx),
      await run(readTool, { file_path: 'empty.js' }, ctx),
      await run(editTool, { file_path: 'cart.js', old_string: 'a\n', new_string: 'A\n' }, ctx),
      await run(todoWriteTool, { todos: [{ content: 'x', status: 'completed', activeForm: 'x' }] }, ctx),
      await run(bashOutputTool, {}, ctx),
      truncate('x'.repeat(50), 20),
    ]
    for (const o of outs) expect(localizeToolOutput(o, 'Read')).toBe(o)
    expect(localizeJob(describeJob(job({}), NOW))).toBe('running for 2m 5s')
    expect(localizeDiagHead('Diagnostics after this edit (tsserver): 1 new error')).toBe('Language server found problems after this edit (tsserver): 1 new error')
    expect(autoDiagnosticsOutcome('Diagnostics after this edit (tsserver): 1 new error + 2 errors')).toBe('1 new error + 2 errors')
  })

  it('reads real Read/Edit/Todo results in Chinese, file text untouched', async () => {
    zh()
    const ctx = repo()
    const read = localizeToolOutput(await run(readTool, { file_path: 'cart.js', limit: 2 }, ctx), 'Read')
    expect(read).toContain('     1\ta')
    expect(read).toContain('（还有 4 行，可从第 3 行继续读）')
    expect(read).not.toMatch(/more lines|offset=/)
    expect(localizeToolOutput(await run(readTool, { file_path: 'cart.js', offset: 50 }, ctx), 'Read')).toBe('（第 50 行之后没有内容）')
    expect(localizeToolOutput('(empty file)', 'Read')).toBe('（空文件）')
    const edit = localizeToolOutput(await run(editTool, { file_path: 'cart.js', old_string: 'a\n', new_string: 'A\n' }, ctx), 'Edit')
    expect(edit.split('\n')[0]).toBe('已编辑 cart.js（替换 1 处）')
    expect(edit).toContain('+ A')
    const todo = localizeToolOutput(await run(todoWriteTool, { todos: [{ content: 'x', status: 'completed', activeForm: 'x' }, { content: 'y', status: 'pending', activeForm: 'y' }] }, ctx), 'TodoWrite')
    expect(todo).toBe('计划已更新（已完成 1/2）。')
    expect(localizeToolOutput(await run(bashOutputTool, {}, ctx), 'BashOutput')).toBe(ZH_CN['Background jobs are not available in this session.'])
    expect(localizeToolOutput('No background jobs in this session.', 'BashOutput')).toBe('此会话中没有后台任务。')
  })

  it('reads background-job words in Chinese', () => {
    zh()
    expect(localizeJob(describeJob(job({}), NOW))).toBe('已运行 2 分 5 秒')
    expect(localizeJob(describeJob(job({ status: 'killed', endedAt: '2026-10-30T10:00:01Z' })))).toBe('运行 1 秒后被停止')
    expect(localizeJob(describeJob(job({ status: 'exited', exitCode: 0, endedAt: '2026-10-30T10:00:03Z' })))).toBe('运行 3 秒后退出（退出码 0）')
    expect(localizeJob(describeJob(job({ status: 'exited', exitCode: null, signal: 'SIGTERM', endedAt: '2026-10-30T10:00:03Z' })))).toBe('运行 3 秒后被 SIGTERM 结束')
    expect(localizeJob('something else')).toBe('something else')
    expect(localizeToolOutput('bg-1 running for 1s: echo hi; sleep 30\n(no new output)', 'BashOutput')).toBe('bg-1 已运行 1 秒：echo hi; sleep 30\n（没有新输出）')
    expect(localizeToolOutput('Stopped bg-1 (sleep 30); killed after 1s.', 'KillBash')).toBe('已停止 bg-1（sleep 30）；运行 1 秒后被停止。')
    expect(localizeToolOutput('No background job "bg-9".\n- bg-1: killed after 1s — sleep 30 (Long build)', 'BashOutput')).toBe('没有后台任务“bg-9”。\n- bg-1：运行 1 秒后被停止 — sleep 30 (Long build)')
  })

  it('touches only core lines in Bash output', () => {
    zh()
    // a command that happens to print core-like lines stays as printed
    expect(localizeToolOutput('Output:\n(5 more)\n(no output)', 'Bash')).toBe('Output:\n(5 more)\n(no output)')
    expect(localizeToolOutput('(no output)', 'Bash')).toBe('（无输出）')
    const started = 'Started background job bg-1 (pid 42). It keeps running while you continue.\nOutput so far:\nbuild started\nRead new output with BashOutput {"bash_id":"bg-1"}; stop it with KillBash {"bash_id":"bg-1"}.'
    const out = localizeToolOutput(started, 'Bash')
    expect(out).toContain('已启动后台任务 bg-1（pid 42）')
    expect(out).toContain('\n目前的输出：\nbuild started\n')
    expect(out).toContain('用 BashOutput {"bash_id":"bg-1"} 读取新输出')
    expect(localizeToolOutput('Background job bg-1 exited 0 after 0s. No output.', 'Bash')).toBe('后台任务 bg-1 运行 0 秒后退出（退出码 0）。没有输出。')
    expect(localizeToolOutput(`ok\n\n${truncate('x'.repeat(50), 20).split('\n')[2]}`, 'Bash')).toContain('中间省略 30 个字符')
  })

  it('reads loop and code-nav errors in Chinese, unknown text as is', () => {
    zh()
    expect(localizeToolOutput('Unknown tool: Skill', 'Skill')).toBe('未知工具：Skill')
    expect(localizeToolOutput('No such folder: lib', 'RepoMap')).toBe('找不到文件夹：lib')
    expect(localizeToolOutput('Unknown skill "deploy". Did you mean: deploy-shop?', 'Skill')).toBe('没有名为“deploy”的技能。你是不是想用：deploy-shop？')
    expect(localizeToolOutput('Blocked by a PreToolUse hook: no reason given', 'Edit')).toBe('被 PreToolUse 钩子拦截：未说明原因')
    expect(localizeToolOutput('(3 more)', 'Glob')).toBe('(3 more)') // a lone line can be a file name; only a trailer is core's
    expect(localizeToolOutput('a.ts\nb.ts\n(3 more)', 'Glob')).toBe('a.ts\nb.ts\n（还有 3 个）')
    expect(localizeToolOutput('Something new', 'Read')).toBe('Something new')
  })

  it('reads the language-server note in Chinese', () => {
    zh()
    expect(localizeDiagHead('Diagnostics after this edit (tsserver): 1 new error + 2 errors (3 more were already there before)')).toBe(
      `${ZH_CN['Language server found problems after this edit']}（tsserver）：1 个新错误 + 2 个错误（另有 3 个在编辑前就已存在）`,
    )
    expect(diagCounts('2 new errors')).toBe('2 个新错误')
    expect(autoDiagnosticsOutcome('Diagnostics after this edit (tsserver): 1 error')).toBe('1 个错误')
  })
})

describe('BL-072e batched / warning notes', () => {
  it('reads every header shape in English and Chinese', () => {
    expect(localizeDiagHead('Diagnostics after this edit and the one before it in this step (fake): 2 errors')).toBe('Language server found problems after this edit and the one before it (fake): 2 errors')
    expect(localizeDiagHead('Diagnostics after the 2 earlier edits in this step (fake): 1 error')).toBe('Language server found problems after the 2 earlier edits in this step (fake): 1 error')
    expect(localizeDiagHead('Diagnostics after this edit (fake): 1 new error (1 more was already there before)')).toBe('Language server found problems after this edit (fake): 1 new error (1 more was already there before)')
    zh()
    expect(localizeDiagHead('Diagnostics after this edit and the 3 before it in this step (fake): 1 new error, 2 new warnings')).toBe('语言服务器在此次编辑及之前 3 次编辑后发现了问题（fake）：1 个新错误，2 个新警告')
    expect(localizeDiagHead('Diagnostics after the earlier edit in this step (fake): 1 warning')).toBe('语言服务器在本步前一次编辑后发现了问题（fake）：1 个警告')
  })
})
