/** Interactive multi-stage gated Workflow Board & SideChat merge UI strings. */
export const ZH_WORKFLOW: Record<string, string> = {
  // 8+1 canonical workflow states
  'Pending start': '待开始',
  'Workflow in progress': '进行中',
  'Awaiting review': '待验收',
  'Gate approved': '已通过',
  'Workflow completed': '已完成',
  'Needs rework': '需返工',
  'Workflow paused': '已暂停',
  'Needs attention': '需处理',
  'Workflow interrupted': '已中断',

  // WorkflowBoard UI
  'Workflow board': '工作流看板',
  'Workflow progress': '工作流进度',
  '{done} of {total} tasks completed ({pct}%)': '已完成 {done} / {total} 项任务（{pct}%）',
  '{n} awaiting review': '{n} 项待验收',
  'Review gate': '验收节点',
  'Stage gate': '阶段把关',
  'Stage {n}': '阶段 {n}',
  'Write scope: {scope}': '写入范围：{scope}',
  'Rework #{n}': '第 {n} 次返工',
  'Acceptance criteria': '验收标准',
  'Agent-reported criteria': '智能体自报验收结果',
  'Rework evidence:': '返工证据：',
  'Approve gate': '验收通过',
  'Approve stage': '整阶段通过',
  'Rework with evidence': '附证据返工',
  'Describe what failed acceptance or needs fixing…': '填写未通过项或修改证据，唤醒原成员返工…',
  'Send for rework': '发送返工',
  'Overlapping write scopes serialized automatically: {pairs}': '重叠写入范围已自动串行排队：{pairs}',

  // SideChat merge-back UI
  'Merge into main chat': '归并结论到主对话',
  'Format side-chat Q&A conclusions into the main composer': '将旁聊多轮问答结论整理归并到主对话输入框',
  '[Side-chat conclusion merged]': '[旁聊结论归并]',
  'Side-chat question': '旁聊问题',
  'Side-chat conclusion': '旁聊结论',
}
