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
import { evalsetCommand, evolveCommand, optimizeCommand } from './selfimprove-cmd'

export const VERSION = '0.3.0'

async function boot(port = 0, proxyAutostart = false) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const enterprise = applyEnterprisePolicy({ dataDir: odeHome(env, os.homedir()), env })
  delete process.env.ODE_DATA_KEY
  if (enterprise.storage.state === 'unavailable') process.stderr.write(`ode: local data is not encrypted: ${enterprise.storage.reason}\n`)
  return startServer({ port, proxyAutostart, recoverWork: false, enterprise, enterpriseApply: (policy) => applyEnterprisePolicy({ policy, dataDir: odeHome(env, os.homedir()), env }) })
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
  if (c.cmd === 'proxy') return proxyCommand(c)
  if (c.cmd === 'evalset' || c.cmd === 'optimize' || c.cmd === 'evolve') {
    const srv = await boot()
    try {
      const client = new AgentClient(srv.url, srv.token)
      return c.cmd === 'evalset' ? await evalsetCommand(client, c) : c.cmd === 'optimize' ? await optimizeCommand(client, c) : await evolveCommand(client, c)
    } finally {
      await srv.close()
    }
  }
  if (c.cmd === 'serve') {
    const srv = await boot(c.port, true)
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

async function proxyCommand(c: Extract<ReturnType<typeof parseArgs>, { cmd: 'proxy' }>): Promise<number> {
  const srv = await boot(0, c.action === 'run')
  try {
    const client = new AgentClient(srv.url, srv.token)
    const show = (p: Awaited<ReturnType<AgentClient['proxy']>>) => {
      if (c.json) return void process.stdout.write(`${JSON.stringify(p)}\n`)
      const lines = [`local proxy: ${p.running ? 'running' : p.enabled ? 'on (starts with the app)' : 'off'}${p.allowed ? '' : ' — not allowed by the enterprise policy'}`, `port: ${p.port}  restore placeholders: ${p.restorePlaceholders ? 'yes' : 'no'}  anthropic: ${p.anthropic ? 'yes' : 'no'}`]
      if (p.url && p.token) lines.push(`OPENAI_BASE_URL=${p.url}`, `OPENAI_API_KEY=${p.token}`)
      if (p.error) lines.push(`problem: ${p.error}`)
      process.stdout.write(`${lines.join('\n')}\n`)
    }
    if (c.action === 'status') return show(await client.proxy()), 0
    if (c.action === 'on' || c.action === 'off') {
      const p = await client.setProxy({ enabled: c.action === 'on', ...(c.port ? { port: c.port } : {}), ...(c.anthropic ? { anthropic: true } : {}), ...(c.restore === false ? { restorePlaceholders: false } : {}) })
      // the switch is saved; this short-lived process does not keep it running
      return show({ ...p, running: false, url: undefined, token: undefined }), 0
    }
    const p = await client.proxy()
    if (!p.allowed) return process.stderr.write('ode: the enterprise policy does not allow the local proxy\n'), 1
    if (!p.enabled) return process.stderr.write('ode: the local proxy is off. Turn it on with: ode proxy on\n'), 1
    if (!p.running) return process.stderr.write(`ode: the local proxy did not start${p.error ? `: ${p.error}` : ''}\n`), 1
    show(p)
    if (!c.json) process.stderr.write('ode: press Ctrl+C to stop. Request contents are never logged.\n')
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve)
      process.once('SIGTERM', resolve)
    })
    return 0
  } finally {
    await srv.close()
  }
}

const code = await main(process.argv.slice(2)).catch((e: unknown) => (process.stderr.write(`ode: ${e instanceof Error ? e.message : String(e)}\n`), 1))
process.exit(code)
