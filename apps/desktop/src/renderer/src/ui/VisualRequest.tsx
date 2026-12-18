import { ChevronDown, Eye, ScanLine, Server } from 'lucide-react'
import { useState } from 'react'
import { useLocale } from '../i18n/react'
import { maskText } from '../lib/mask'
import type { VisualDraft } from '../lib/visual-request'
import { frameworkName } from '../lib/visual-stack'
import { StackFields } from './StackFields'
import './visual-request.css'

export function VisualRequest({ value, update, disabled, runtime, model }: {
  value: VisualDraft; update(next: VisualDraft): void; disabled: boolean; runtime?: boolean; model?: string
}) {
  const zh = useLocale().locale === 'zh-CN'
  const framework = value.stack?.framework ? frameworkName(value.stack) : undefined
  const [open, expand] = useState(!!framework)
  const n = value.clicks.split('\n').filter(s => !!s.trim()).length
  const patch = (p: Partial<VisualDraft>) => update({ ...value, ...p })
  const review = !!value.reviewModel
  const launch = !!value.launch
  const extended = launch || review || value.repairLimit !== undefined
  const changed = review && model !== value.reviewModel
  const repairs = value.repairLimit ?? (review || launch ? 2 : 1)
  return <div className="vs-setup" data-enabled={value.enabled}>
    <div className="vs-summary">
      <label><input type="checkbox" data-testid="visual-enable" checked={value.enabled} disabled={disabled}
        onChange={e => patch({ enabled: e.target.checked, launch: false, reviewModel: undefined, repairLimit: undefined })} />
        {zh ? '自动视觉验收' : 'Visual checks'}</label>
      {value.enabled && <>
        {review && <span className="vs-chosen"><Eye size={13} aria-hidden />{zh ? '模型看图' : 'Image review'}</span>}
        {launch && <span className="vs-chosen"><Server size={13} aria-hidden />{framework ?? (zh ? '前后端' : 'Services')}</span>}
        {!launch && !review && <span>{zh ? '桌面 + 手机' : 'Desktop + mobile'}</span>}
        <button type="button" data-testid="visual-options" aria-expanded={open} onClick={() => expand(!open)}>
          <ScanLine size={14} />
          {n ? zh ? n + ' 步操作' : n + ' clicks' : zh ? '验收条件' : 'Checks'}
          {value.expected && <bdi>{value.expected}</bdi>}
          <ChevronDown size={13} />
        </button>
      </>}
    </div>
    {value.enabled && open && <div className="vs-edit">
      {(runtime || extended) && <>
        <div className="vs-options">
          <label><input type="checkbox" data-testid="visual-vision" disabled={disabled || (!review && (!runtime || !model))}
            checked={review} onChange={e => patch({ reviewModel: e.target.checked ? model : undefined })} />
            {zh ? '模型看图' : 'Image review'}</label>
          <label><input type="checkbox" data-testid="visual-stack" disabled={disabled || (!launch && !runtime)}
            checked={launch} onChange={e => patch({ launch: e.target.checked })} />
            {framework ? (zh ? '本次启动 ' : 'Start ') + framework : zh ? '启动前后端' : 'Start services'}</label>
          <label>{zh ? '每个折页最多修复' : 'Repairs per Fold'}
            <select data-testid="visual-repairs" value={repairs} disabled={disabled || !runtime}
              onChange={e => patch({ repairLimit: Number(e.target.value) })}>
              {[0,1,2,3].map(n => <option key={n} value={n}>{n === 0 ? zh ? '关闭' : 'Off' : zh ? n + ' 次' : n}</option>)}
            </select></label>
        </div>
        {!runtime ? <p role="alert">{zh ? '连接已改变，请关闭并重新启用视觉验收。' : 'Connection changed. Turn visual checks off and back on.'}</p>
          : changed ? <p role="alert">{zh ? '模型已改变，请重新勾选「模型看图」。' : 'Model changed. Select image review again to confirm.'}</p>
          : !model && <p>{zh ? '需要能看图的模型，或在子智能体设置中指定视觉转述模型。'
            : 'Choose a vision model or set a vision relay in Sub-agents to enable image review.'}</p>}
        {review && <div className="vs-more">
          <p>{zh ? '本次任务的每轮检查会将桌面和手机截图发给 ' : 'Each check sends desktop and phone screenshots to '}
            <bdi>{maskText(value.reviewModel!)}</bdi>{zh ? '。请先移除页面上的敏感内容。' : '. Remove private content from the page first.'}</p>
          <label>{zh ? '画面要求' : 'Visual goal'}
            <textarea disabled={disabled} data-testid="visual-goal" rows={2} maxLength={512}
              value={value.goal ?? ''} onChange={e => patch({ goal: e.target.value })}
              placeholder={zh ? '例如，确认两种尺寸下主按钮醒目，图例没有遮住曲线。'
                : 'For example, check that the primary action stands out and legends do not cover the graph.'} /></label>
        </div>}
        {framework && !launch && <p>{zh ? '此项目需启动服务才能验收。勾选后，每个折页会单独请求启动许可。'
          : 'This preview needs running services. Each Fold will request launch approval.'}</p>}
        {launch && <div className="vs-more">
          {!framework && <p>{zh ? '每个折页在获准后用 Node 运行自己的两份脚本。请只运行可信项目。'
            : 'With approval, each Fold runs its own pair of Node scripts. Only run trusted projects.'}</p>}
          <StackFields stack={value.stack ?? { frontend: '', backend: '' }} update={stack => patch({ stack })}
            disabled={disabled} prefix="visual" zh={zh} />
        </div>}
      </>}
      <p>{zh ? '每个折页检查自己的页面。联合验收时，在桌面和手机上分别重放以下操作。' :
        'Each Fold checks its own page. Joint verification repeats these steps on desktop and phone.'}</p>
      <label>{zh ? '按顺序点击，每行一个选择器' : 'Clicks in order, one selector per line'}
        <textarea disabled={disabled} spellCheck={false} data-testid="visual-clicks" rows={3} maxLength={5130}
          value={value.clicks} onChange={e => patch({ clicks: e.target.value })} placeholder={'#round\n#plus\n#book'} /></label>
      <div className="vs-assertion">
        <label>{zh ? '结果控件' : 'Result selector'}<input data-testid="visual-selector" maxLength={512} disabled={disabled}
          spellCheck={false} value={value.selector} onChange={e => patch({ selector: e.target.value })} placeholder="#paid" /></label>
        <label>{zh ? '预期文字' : 'Expected label'}<input data-testid="visual-expected" maxLength={128} disabled={disabled}
          value={value.expected} onChange={e => patch({ expected: e.target.value })} placeholder="¥432" /></label>
      </div>
      <p>{zh ? '留空检查初始画面。验收条件会发给模型，保存在任务记录中。' :
        'Leave blank to check the initial page. Checks go to the model and are saved with the task.'}</p>
    </div>}
  </div>
}
