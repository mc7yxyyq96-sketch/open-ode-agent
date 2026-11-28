// The scripted 'Mock' provider is for tests and screenshots: a packaged build never offers it, unless the packaged
// smoke test opts in with ODE_ALLOW_MOCK=1.
export function serverEnvFor(env: NodeJS.ProcessEnv, packaged: boolean): NodeJS.ProcessEnv {
  if (!packaged || env.ODE_ALLOW_MOCK === '1') return env
  const { ODE_MOCK_SCRIPT: _drop, ...rest } = env
  return { ...rest, ODE_AGENT_NO_MOCK: '1' }
}
