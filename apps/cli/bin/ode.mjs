#!/usr/bin/env node
// Open Ode Agent CLI launcher. A bundled build (dist/ode.mjs, `pnpm build:cli`) runs as is; from a source checkout the
// TypeScript entry runs through tsx (a dev dependency of the workspace). Nothing here touches the network.
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bundled = fileURLToPath(new URL('../dist/ode.mjs', import.meta.url))
if (existsSync(bundled)) {
  await import(pathToFileURL(bundled).href)
} else {
  const { register } = await import('tsx/esm/api')
  register()
  await import(new URL('../src/main.ts', import.meta.url).href)
}
