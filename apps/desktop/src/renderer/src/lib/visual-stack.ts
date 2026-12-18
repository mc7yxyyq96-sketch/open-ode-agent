import type { LiveFramework, LiveStack } from '@ode/core'
import { maskOutput } from './mask'

export function cleanStack({ frontend, backend, files, framework, app }: LiveStack): LiveStack {
  const extra = files?.map(f => f.trim()).filter(Boolean)
  return { frontend: frontend.trim(), backend: backend.trim(), ...(extra?.length ? { files: extra } : {}),
    ...(framework && { framework }), ...(app && { app }) }
}

export function sameStack(a?: LiveStack, b?: LiveStack) {
  return a?.framework === b?.framework && a?.app === b?.app && a?.frontend === b?.frontend &&
    a?.backend === b?.backend && JSON.stringify(a?.files ?? []) === JSON.stringify(b?.files ?? [])
}

export function frameworkName(stack: LiveStack) {
  if (stack.framework === 'fastapi') return 'FastAPI'
  return (stack.framework === 'next' ? 'Next.js' : 'Vite') + (stack.backend ? ' + FastAPI' : '')
}

export function frameworkFiles(stack: LiveStack) {
  return [stack.frontend, stack.backend && stack.backend + ' · ' + stack.app].filter(Boolean)
}

// A server's scan is a suggestion, never authority to start an app. In
// particular an old/malformed reply cannot turn a manifest into a document.
export function frameworkChoice(value: unknown): value is LiveFramework {
  if (!value || typeof value !== 'object' || !('stack' in value) || !('entry' in value)) return false
  const stack = value.stack as LiveStack | undefined
  if (!stack?.framework || validateStack(stack, false)) return false
  return value.entry === (stack.framework === 'fastapi' ? stack.backend : stack.framework === 'vite'
    ? stack.frontend.replace(/package\.json$/, 'index.html') : stack.frontend)
}

// These checks give feedback before the request is sent. The runtime separately
// validates the paths, checks file access and obtains execution permission.
export function validateStack(stack: LiveStack, zh: boolean): string | undefined {
  const { frontend, backend, files = [], framework, app } = stack
  const invalid = zh ? '项目配置有误，请重新查找入口。' : 'Invalid project settings. Scan for entries again.'
  if (typeof frontend !== 'string' || typeof backend !== 'string' ||
    Object.keys(stack).some(k => !['framework', 'app', 'frontend', 'backend', 'files'].includes(k))) return invalid
  const path = (f: string) => f.length > 0 && f.length <= 512 && f === maskOutput(f) &&
    !/[\\%?:#*<>"|\p{Cc}\p{Cf}]/u.test(f) && f.split('/').every(p =>
      p && p === p.trim() && !p.startsWith('.') && !p.endsWith('.') &&
      !/^(private|secrets?|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))
  if (framework !== undefined) {
    const file = (f: string) => path(f) && f.split('/').every(p => /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(p) &&
      !/^(vendor|dist|out|build|coverage|target|venv|__pycache__)(?:\.|$)/i.test(p))
    const web = framework === 'fastapi' ? !frontend && !!backend
      : (framework === 'vite' || framework === 'next') && file(frontend) && /(^|\/)package\.json$/.test(frontend)
    const api = backend ? file(backend) && backend !== '__init__.py' && /(^|\/)[A-Za-z_]\w*\.py$/.test(backend) &&
      typeof app === 'string' && /^[A-Za-z_]\w{0,127}$/.test(app) && app === maskOutput(app) : app === undefined
    return stack.files === undefined && web && api ? undefined : invalid
  }
  if (app !== undefined) return invalid
  if (![frontend, backend].every(f => path(f) && /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(f) && /\.(?:cjs|mjs|js)$/i.test(f)))
    return zh ? '请填写前端和后端的 Node 入口，使用项目内不含空格的 .js、.mjs 或 .cjs 相对路径。'
      : 'Provide two relative .js, .mjs or .cjs paths without spaces for the frontend and backend.'
  if (files.length > 24 || !files.every(f => path(f) && /\.(?:cjs|mjs|js|json)$/i.test(f)))
    return zh ? '最多附带 24 个 JS 或 JSON 文件，每行填写一个项目内的相对路径。'
      : 'Include at most 24 extra JS or JSON files. Enter one relative path per line.'
  const all = [frontend, backend, ...files].map(f => f.normalize().toLowerCase())
  if (new Set(all).size !== all.length)
    return zh ? '两个入口和附带文件的路径不能重复。' : 'Use distinct paths for the launchers and extra files.'
}
