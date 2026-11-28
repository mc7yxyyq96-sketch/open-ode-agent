// vitest setup: the suite must never spend money. Real provider keys are removed from the env
// (so spawned CLIs/servers inherit none) and fetches to paid model APIs fail loudly.
const KEY_VARS = ['DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY']
for (const k of KEY_VARS) delete process.env[k]
for (const k of ['DEEPSEEK_BASE_URL', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) delete process.env[k]
// BL-107b slice 11: the CLI follows LANG for its own text; tests read English unless they ask for Chinese
process.env.ODE_UI_LANG = 'en'
// BL-109e: the dev spend mirror and spend-day zone are the user's real settings; tests never write or follow them
// BL-168: never ask the real GitHub CLI for its token in tests (connector tests inject a fake gh)
process.env.ODE_GH_CLI = '0'
for (const k of ['ODE_SPEND_LEDGER', 'ODE_SPEND_TZ', 'ODE_EVAL_RESULTS']) delete process.env[k]

export const PAID_HOSTS = ['api.deepseek.com', 'api.anthropic.com', 'api.openai.com']
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
  let host = ''
  try {
    host = new URL(String(url)).hostname
  } catch {}
  if (PAID_HOSTS.includes(host)) throw new Error(`blocked a real model API call in tests: ${host}`)
  return realFetch(input, init)
}) as typeof fetch
