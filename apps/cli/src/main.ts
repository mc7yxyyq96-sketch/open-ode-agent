// Open Ode Agent CLI entry (bin/ode.mjs). Local only: the server listens on 127.0.0.1 with a random token, and the
// enterprise policy (outbound allowlist, masking, local encryption) is applied to this process before it starts.
import os from 'node:os'
import path from 'node:path'
import { AgentClient } from '@ode/client'
import { applyEnterprisePolicy, loadEnterprisePolicy, managedPolicyPath, odeHome } from '@ode/core'
import { startServer } from '@ode/server'
import { HELP, parseArgs } from './args'
import { exitCodeFor, HEADLESS_DENY, headlessAction } from './headless'
import { policyText } from './policy-text'

export const VERSION = '0.1.0'

async function boot(port = 0) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const enterprise = applyEnterprisePolicy({ dataDir: odeHome(env, os.homedir()), env })
  delete process.env.ODE_DATA_KEY
  if (enterprise.storage.state === 'unavailable') process.stderr.write(`ode: local data is not encrypted: ${enterprise.storage.reason}\n`)
  return startServer({ port, enterprise, enterpriseApply: (policy) => applyEnterprisePolicy({ policy, dataDir: odeHome(env, os.homedir()), env }) })
}

export async function main(argv: readonly string[]): Promise<number> {
  const c = parseArgs(argv)
  if (c.cmd === 'help') return process.stdout.write(HELP), 0
  if (c.cmd === 'version') return process.stdout.write(`ode ${VERSION}\n`), 0
  if (c.cmd === 'error') return process.stderr.write(`ode: ${c.message}\n`), 2
  if (c.cmd === 'policy') {
    const p = loadEnterprisePolicy()
    const files = { userFile: path.join(odeHome(), 'enterprise.json'), managedFile: managedPolicyPath() }
    process.stdout.write(c.json ? `${JSON.stringify({ ...p, ...files }, null, 2)}\n` : policyText(p, files))
    return 0
  }
  if (c.cmd === 'serve') {
    const srv = await boot(c.port)
    process.stdout.write(`${JSON.stringify({ url: srv.url, token: srv.token })}\n`)
    await new Promise<void>((resolve) => {
      const stop = () => void srv.close().then(resolve)
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    return 0
  }
  // run
  const srv = await boot()
  try {
    const client = new AgentClient(srv.url, srv.token)
    const [provider, ...model] = (c.model ?? '').split('/')
    const s = await client.createSession({ cwd: path.resolve(c.cwd ?? process.cwd()), mode: c.mode, ...(c.model ? { provider: provider as any, model: model.join('/') } : {}) })
    const id = s.meta.id
    let answer = ''
    const reason = await new Promise<string>((resolve, reject) => {
      const sub = client.subscribe(id, (e) => {
        const a = headlessAction(e)
        if (!a) return
        if (a.kind === 'text') {
          answer += a.text
          if (!c.json) process.stdout.write(a.text)
        } else if (a.kind === 'deny') {
          process.stderr.write(`ode: refused ${a.name} (headless run, nobody to approve)\n`)
          void client.answer(id, a.requestId, { decision: 'deny', message: HEADLESS_DENY }).catch(() => {})
        } else if (a.kind === 'skip') void client.answerQuestion(id, a.requestId, { skipped: true, message: HEADLESS_DENY }).catch(() => {})
        else if (a.kind === 'error') process.stderr.write(`ode: ${a.message}\n`)
        else (sub.close(), resolve(a.reason))
      })
      sub.done.catch(reject)
      void client.send(id, c.prompt).catch(reject)
    })
    if (c.json) process.stdout.write(`${JSON.stringify({ sessionId: id, reason, answer })}\n`)
    else if (answer && !answer.endsWith('\n')) process.stdout.write('\n')
    return exitCodeFor(reason)
  } finally {
    await srv.close()
  }
}

const code = await main(process.argv.slice(2)).catch((e: unknown) => (process.stderr.write(`ode: ${e instanceof Error ? e.message : String(e)}\n`), 1))
process.exit(code)
