import type { LiveStack } from '@ode/core'
import { maskOutput } from './mask'

export function cleanStack({ frontend, backend, files }: LiveStack): LiveStack {
  const extra = files?.map(f => f.trim()).filter(Boolean)
  return { frontend: frontend.trim(), backend: backend.trim(), ...(extra?.length ? { files: extra } : {}) }
}

// These checks give feedback before the request is sent. The runtime separately
// validates the paths, checks file access and obtains execution permission.
export function validateStack(stack: LiveStack, zh: boolean): string | undefined {
  const { frontend, backend, files = [] } = stack
  const path = (f: string) => f.length > 0 && f.length <= 512 && f === maskOutput(f) &&
    !/[\\%?:#*<>"|\p{Cc}\p{Cf}]/u.test(f) && f.split('/').every(p =>
      p && p === p.trim() && !p.startsWith('.') && !p.endsWith('.') &&
      !/^(private|secrets?|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))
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
