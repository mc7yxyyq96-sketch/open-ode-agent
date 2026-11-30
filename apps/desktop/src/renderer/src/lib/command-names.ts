/**
 * Chinese names for `/` commands. In the Chinese UI each built-in command and each bundled skill gets a
 * short Chinese alias (`/refine` → `/复盘`): the menu shows the alias, the Chinese description and the
 * English name as a small tag. Both names run the command, in either language, so typed habits and
 * docs keep working. Pinyin keys let the menu filter while a Chinese IME is still composing
 * (`/fupan` or `/fp` finds `/复盘`). Skills you wrote yourself keep their own name and description.
 * Pure (no React) so it can be unit-tested.
 */
import { translate, type Locale } from '../i18n'
import type { SlashCommand } from './picker'

export interface CommandName {
  /** the Chinese command name, without the slash */
  zh: string
  /** full pinyin and initials, for filtering while an IME composes */
  pinyin: string[]
}

/** Built-in commands (lib/picker.ts builtinCommands). */
export const BUILTIN_ZH: Record<string, CommandName> = {
  compact: { zh: '压缩', pinyin: ['yasuo', 'ys'] },
  refine: { zh: '复盘', pinyin: ['fupan', 'fp'] },
  optimize: { zh: '优化', pinyin: ['youhua', 'yh'] },
  evolve: { zh: '进化', pinyin: ['jinhua', 'jh'] },
  mode: { zh: '模式', pinyin: ['moshi', 'ms'] },
  model: { zh: '模型', pinyin: ['moxing', 'mx'] },
  think: { zh: '思考', pinyin: ['sikao', 'sk'] },
  new: { zh: '新会话', pinyin: ['xinhuihua', 'xhh'] },
  goal: { zh: '目标', pinyin: ['mubiao', 'mb'] },
  preset: { zh: '预设', pinyin: ['yushe', 'ys'] },
}

/** Bundled skills (packages/core/src/skills/builtin.ts): name → Chinese name and the English description it ships with. */
export const SKILL_ZH: Record<string, CommandName & { en: string }> = {
  'code-review': { zh: '代码审查', pinyin: ['daimashencha', 'dmsc'], en: 'Review a diff, branch or pull request: find bugs, risks and missing tests, then report by severity.' },
  'debug-methodically': { zh: '排查问题', pinyin: ['paichawenti', 'pcwt'], en: 'Find the cause of a bug before changing code: reproduce, narrow down, fix the cause, prove the fix.' },
  'create-skill': { zh: '创建技能', pinyin: ['chuangjianjineng', 'cjjn'], en: 'Write a new SKILL.md (name, description, steps) so a repeatable task becomes a reusable skill.' },
  'ui-critique': { zh: '界面评审', pinyin: ['jiemianpingshen', 'jmps'], en: 'Review a UI (screenshot, URL or description): clarity, hierarchy, accessibility and concrete fixes.' },
  'write-agents-md': { zh: '项目说明', pinyin: ['xiangmushuoming', 'xmsm'], en: "Write or update an AGENTS.md (or ASSISTANT.md) with the project's real commands, layout and do/don't rules." },
  'git-commit': { zh: '提交信息', pinyin: ['tijiaoxinxi', 'tjxx'], en: 'Draft a clear commit message from the staged or unstaged diff; split unrelated changes when needed.' },
  'write-tests': { zh: '写测试', pinyin: ['xieceshi', 'xcs'], en: 'Add or extend tests for a change: find coverage gaps, write failing cases first, then make them pass.' },
  'refactor-safely': { zh: '安全重构', pinyin: ['anquanchonggou', 'aqcg'], en: 'Refactor without changing behaviour: keep tests green, take small steps, leave a short note of what moved.' },
  'fix-ci': { zh: '修复检查', pinyin: ['xiufujiancha', 'xfjc'], en: 'Diagnose a CI or local check failure: reproduce, find the first real error, fix the cause, re-run the check.' },
  'api-change': { zh: '接口变更', pinyin: ['jiekoubiangeng', 'jkbg'], en: 'Design or apply a small API change: contract, callers, tests, and a short migration note.' },
  'release-notes': { zh: '发布说明', pinyin: ['fabushuoming', 'fbsm'], en: 'Draft release notes from commits or a changelog: user-facing highlights, breaking changes, and upgrade steps.' },
  brainstorm: { zh: '头脑风暴', pinyin: ['tounaofengbao', 'tnfb'], en: 'Generate varied ideas for a goal, then cluster and pick a shortlist with next steps.' },
  checklist: { zh: '清单', pinyin: ['qingdan', 'qd'], en: 'Turn a goal or process into a clear checklist: ordered steps, owners optional, done-when criteria.' },
  'git-conflict': { zh: '解决冲突', pinyin: ['jiejuechongtu', 'jjct'], en: 'Resolve a git merge or rebase conflict: find files, choose sides, test, then continue.' },
  'pr-checklist': { zh: '合并检查', pinyin: ['hebingjiancha', 'hbjc'], en: 'Walk a pull-request checklist before merge: scope, tests, docs, risk and reviewer notes.' },
  'api-design': { zh: '接口设计', pinyin: ['jiekousheji', 'jksj'], en: 'Sketch a small API design: resources, errors, compatibility and a short example.' },
  'regex-cookbook': { zh: '正则', pinyin: ['zhengze', 'zz'], en: 'Craft or explain a regex with plain examples, capture groups and a safe test plan.' },
  'css-layout-debug': { zh: '布局调试', pinyin: ['bujutiaoshi', 'bjts'], en: 'Debug a CSS layout issue: reproduce, isolate overflow/flex/grid/stacking, then fix with a minimal change.' },
}

/** Argument hints shown after the name. */
export const ARGS_EN = ['[focus]', '[skill:name]', '<mode>', '<model>', '<level>', '[objective]', '[name]', '<task>'] as const

/**
 * The command list in `locale`. English: unchanged. Chinese: built-ins and bundled skills get their
 * Chinese alias and pinyin keys, descriptions and argument hints are translated. A skill is only
 * renamed when it still carries the bundled description (a skill of yours with the same name is left alone),
 * and an alias is skipped if another command already uses that word as its name.
 */
export function localizeCommands(cmds: SlashCommand[], locale: Locale): SlashCommand[] {
  if (locale === 'en') return cmds
  const tr = (s: string) => translate(locale, s)
  const taken = new Set(cmds.map((c) => c.name))
  return cmds.map((c) => {
    const known = c.kind === 'builtin' ? BUILTIN_ZH[c.name] : SKILL_ZH[c.name] && SKILL_ZH[c.name]!.en === c.description ? SKILL_ZH[c.name] : undefined
    const out: SlashCommand = { ...c }
    if (c.kind === 'builtin' || known) out.description = tr(c.description)
    if (c.args) out.args = tr(c.args)
    if (known && !taken.has(known.zh)) {
      out.alias = known.zh
      out.keys = known.pinyin
    }
    return out
  })
}
