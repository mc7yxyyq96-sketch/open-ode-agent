import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Two workers by default: test files start git, MCP servers and shells, so more workers mostly add load.
    // `pnpm test --maxWorkers=N` or VITEST_MAX_WORKERS=N still decides for one run.
    maxWorkers: 2,
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    exclude: [...configDefaults.exclude],
    setupFiles: ['test/no-paid-providers.ts'],
    // one temp folder per run (TMPDIR), removed at the end
    globalSetup: ['test/tmp-run-dir.ts'],
    testTimeout: 30000,
  },
})
