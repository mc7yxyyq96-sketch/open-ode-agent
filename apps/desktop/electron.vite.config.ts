import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// Workspace packages ship TypeScript source, so they are bundled; real npm deps of the
// desktop app (only @vscode/ripgrep, which resolves a native binary path) stay external.
const bundleWorkspace = { exclude: ['@ode/core', '@ode/server', '@ode/client'] }

/** BL-090c: renderer vendor chunks (checked by test/cold-start.test.ts: every chunk stays under 500 kB). */
export const RENDERER_CHUNKS = [
  { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
  { name: 'markdown', test: /node_modules[\\/](react-markdown|remark-[^\\/]+|rehype-[^\\/]+|unified|micromark[^\\/]*|mdast-[^\\/]+|hast-[^\\/]+|unist-[^\\/]+|vfile[^\\/]*|property-information|space-separated-tokens|comma-separated-tokens|html-url-attributes|decode-named-character-reference|character-entities[^\\/]*|devlop|bail|trough|is-plain-obj|estree-util-[^\\/]+|ccount|markdown-table|longest-streak|zwitch|trim-lines|style-to-[^\\/]+|inline-style-parser|extend)[\\/]/, priority: 20 },
  { name: 'icons', test: /node_modules[\\/]lucide-react[\\/]/, priority: 20 },
  { name: 'i18n-zh', test: /src[\\/]renderer[\\/]src[\\/]i18n[\\/]zh-CN\.ts$/, priority: 20 },
  // side panels and strips that are on screen from the start (the entry keeps App + chat UI)
  { name: 'panels', test: /src[\\/]renderer[\\/]src[\\/]ui[\\/](FilePeek|Memory|Experience|Search|Worktrees|Inbox|Agents|HooksView|Audit|Panels|Queue|SideChat)\.tsx$/, priority: 15 },
  { name: 'client', test: /packages[\\/](client|core|server)[\\/]/, priority: 10 },
]

export default defineConfig({
  main: {
    build: {
      minify: true,
      sourcemap: false,
      externalizeDeps: bundleWorkspace,
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          server: resolve(__dirname, '../../packages/server/src/main.ts'),
          // BL-070b: RepoMap parse worker, started by the server next to server.js
          'repo-map-worker': resolve(__dirname, '../../packages/core/src/codeintel/parse-worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: bundleWorkspace,
      // sandboxed preloads must be CommonJS
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          'quick-ask': resolve(__dirname, 'src/preload/quick-ask.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      minify: true,
      // `ODE_RENDERER_SOURCEMAP=1 pnpm build` + `node scripts/chunk-report.mjs` shows what each chunk holds
      sourcemap: process.env.ODE_RENDERER_SOURCEMAP === '1',
      rolldownOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
        // BL-090c: stable vendor chunks instead of one 1.5 MB entry (pages are lazy, see ui/LazyPages.tsx)
        output: { codeSplitting: { groups: RENDERER_CHUNKS } },
      },
    },
    plugins: [react()],
    // BL-011: the highlight worker is an ES module worker (code-split Shiki grammars inside it)
    worker: { format: 'es' },
  },
})
