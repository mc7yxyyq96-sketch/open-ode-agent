import type { LiveStack } from '@ode/core'
import { maskText } from '../lib/mask'
import { frameworkFiles, frameworkName } from '../lib/visual-stack'
import './stack-fields.css'

export function FrameworkInfo({ stack, zh }: { stack: LiveStack; zh: boolean }) {
  return <div className="vs-framework" data-testid="framework-info">
    <strong>{frameworkName(stack)}</strong>
    {frameworkFiles(stack).map(file => <code key={file}>{maskText(file)}</code>)}
    <p>{zh ? '将使用本机已装依赖执行项目代码。不会自动安装依赖。请仅运行可信项目。'
      : 'Runs project code with installed dependencies. Nothing will be installed. Only run trusted projects.'}</p>
  </div>
}

export function StackFields({ stack, update, disabled, zh, prefix }: {
  stack: LiveStack; update(next: LiveStack): void; disabled: boolean; zh: boolean; prefix: string
}) {
  if (stack.framework) return <FrameworkInfo stack={stack} zh={zh} />
  return <div className="vs-stack">
    <label>{zh ? '前端入口' : 'Frontend entry'}
      <input data-testid={prefix + '-frontend'} disabled={disabled} placeholder="web.mjs" maxLength={512} spellCheck={false}
        value={stack.frontend} onChange={e => update({ ...stack, frontend: e.target.value })} /></label>
    <label>{zh ? '后端入口' : 'Backend entry'}
      <input data-testid={prefix + '-backend'} disabled={disabled} placeholder="api.mjs" maxLength={512} spellCheck={false}
        value={stack.backend} onChange={e => update({ ...stack, backend: e.target.value })} /></label>
    <label>{zh ? '附带的 JS 或 JSON 文件（可选，每行一个）' : 'Extra JS or JSON files (optional, one per line)'}
      <textarea data-testid={prefix + '-files'} disabled={disabled} rows={1} maxLength={12312} spellCheck={false}
        placeholder="data/products.json" value={stack.files?.join('\n') ?? ''}
        onChange={e => update({ ...stack, files: e.target.value.split('\n') })} /></label>
    <details>
      <summary>{zh ? 'Node 服务启动要求' : 'Node service requirements'}</summary>
      <p>{zh ? '入口为项目内的相对路径。服务应监听注入的 HOST 和 PORT，GET /health 返回 200，响应头 X-OpenOde-Ready 返回环境变量 OPENODE_READY_TOKEN 的值。前端通过 /api/ 读取后端数据。'
        : 'Enter project-relative paths. Listen on HOST and PORT. GET /health must return 200 with X-OpenOde-Ready set to OPENODE_READY_TOKEN from the environment. The frontend can read backend data through /api/.'}</p>
    </details>
  </div>
}
