export const deliveryZhCN = {
  historical:'正在查看历史交付；上方状态属于最新交付。', runDisabled:'启用 Agent Runtime 后可以关联运行记录。',
  title:'交付与验收', draft:'尚无交付', submitted:'待验收', accepted:'已接受', rejected:'需修改', reopened:'已重新打开',
  help:'提交修改说明和逐项检查结果，由你对照任务验收标准确认。此处不会执行代码或自动发布。',
  claims:'检查结果和外部链接由报告者提供，平台未独立运行这些测试或验证外部内容。',
  new:'提交交付报告', summary:'修改说明', criterion:'验收项', outcome:'报告结果', evidence:'检查方法与证据',
  passed:'报告通过', failed:'报告失败', not_run:'尚未检查', addCheck:'增加验收项', remove:'移除',
  artifacts:'交付物与版本', label:'名称', url:'HTTPS 链接', version:'版本或提交标识（可选）', addArtifact:'增加交付物',
  attachRun:'关联 Agent 运行', mateId:'Agent ID', taskId:'运行任务 ID', runId:'运行 ID', runUnavailable:'当前无法核验运行记录，请恢复权限或服务后重试。',
  runStatus:'Runtime 当前状态', runNote:'运行完成不代表验收标准已满足。',
  reason:'验收说明或重新打开原因', confirm:'我已对照任务验收标准检查本次交付，确认记录以下决定。',
  accept:'接受交付', reject:'退回修改', reopen:'重新打开', history:'交付与验收历史', view:'查看此交付',
  refresh:'刷新', more:'更早记录', latest:'最新交付', loading:'正在加载交付记录…', error:'交付操作未完成，请刷新后检查状态。未提交内容保留在当前表单中。',
  conflict:'记录已变化或当前状态不允许此操作，请刷新后重试。', missing:'此交付不可访问，请刷新反馈。',
  submit:'提交报告', cancel:'取消', actor:'记录来源', portal:'工作区用户', mcp:'MCP Agent', runtime:'Agent Runtime'
} as const;
