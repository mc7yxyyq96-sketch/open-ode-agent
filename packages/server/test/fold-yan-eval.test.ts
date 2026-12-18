import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { evaluationVerdict, worktreeEvaluator, type InProcess } from '../src/headless-eval'

describe('K6 · headless acceptance', () => {
  it.each([
    ['stop', undefined, false, 0, 'unverified'],
    ['error', 0, false, 0, 'failed'],
    ['stop', 1, false, 0, 'failed'],
    ['stop', 0, false, 1, 'passed'],
    ['timeout', 0, false, 0, 'failed'],
    ['loop', 0, false, 0, 'failed'],
    ['stop', 0, true, 0, 'failed'],
  ] as const)('reason %s, exit %s, cancelled %s', (reason, exit, cancelled, score, verification) => {
    expect(evaluationVerdict(reason, exit, cancelled)).toEqual({ score, verification })
  })

  it('does no work after cancellation, including git checkout', async () => {
    const evaluate = worktreeEvaluator({ request() { throw new Error('unexpected') } }, { signal: AbortSignal.abort(), project: '/not-a-repository' })
    expect(await evaluate([], { id: 'cancel', prompt: 'test', check: 'exit 0' })).toMatchObject({ score: 0, verification: 'failed' })
  })

  it('exercises real git worktrees and SSE, skipping unchecked or interrupted work even when the model claims success', async () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-eval-'))
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' })
    try {
      git('init', '-q')
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'test')
      const initial = git('worktree', 'list')
      let emitError = false
      const server: InProcess = {
        async request(url) {
          if (url.endsWith('/events')) {
            const stream = [{ type: 'message.delta', text: 'All tests passed' }, ...(emitError ? [{ type: 'error', message: 'failed' }] : []), { type: 'done', reason: 'stop' }]
            return new Response(stream.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''))
          }
          return Response.json({ meta: { id: 'trial' } })
        },
      }
      const evaluate = worktreeEvaluator(server, { project })
      expect(await evaluate([], { id: 'a', prompt: 'test' })).toMatchObject({ score: 0, verification: 'unverified', feedback: expect.stringContaining('No check configured') })
      emitError = true
      expect(await evaluate([], { id: 'b', prompt: 'test', check: 'exit 0' })).toMatchObject({ score: 0, verification: 'failed', feedback: expect.stringContaining('Check skipped') })
      expect(git('worktree', 'list')).toBe(initial)
    } finally {
      fs.rmSync(project, { recursive: true, force: true })
    }
  })
})
