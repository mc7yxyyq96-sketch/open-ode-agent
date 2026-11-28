// Shiki tokenizer core shared by the highlight worker and the main-thread fallback.
// The core, the JS regex engine and each grammar load on first use, in their own chunks.
// Colors come from the css-variables theme, so token colors are our design tokens and follow the theme.
import type { HighlighterCore, ThemedToken } from 'shiki/core'

const LOADERS: Record<string, () => Promise<any>> = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
}

export const LANGS = Object.keys(LOADERS)

export type Tok = Pick<ThemedToken, 'content' | 'color' | 'fontStyle'>

let core: Promise<HighlighterCore> | undefined
const loaded = new Map<string, Promise<void>>()

function highlighter() {
  core ??= (async () => {
    const [{ createHighlighterCore, createCssVariablesTheme }, { createJavaScriptRegexEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ])
    return createHighlighterCore({
      themes: [createCssVariablesTheme({ name: 'tokens', variablePrefix: '--shiki-', fontStyle: true })],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    })
  })()
  return core
}

/** Tokenize with a canonical grammar name (see `normalizeLang`). */
export async function shikiTokens(code: string, lang: string): Promise<Tok[][]> {
  const h = await highlighter()
  if (!loaded.has(lang)) loaded.set(lang, LOADERS[lang]!().then((m) => h.loadLanguage(m.default)))
  await loaded.get(lang)
  return h
    .codeToTokensBase(code, { lang, theme: 'tokens' })
    .map((line) => line.map(({ content, color, fontStyle }) => (fontStyle ? { content, color, fontStyle } : { content, color })))
}
