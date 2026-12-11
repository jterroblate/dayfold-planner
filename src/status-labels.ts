// Stable API/domain values stay unchanged when presentation language changes.
export type DeadlineState =
  | 'scheduled'
  | 'normal'
  | 'near'
  | 'due'
  | 'overdue'
  | 'completed'
  | 'cancelled'
export type AIConfigState =
  | 'checking'
  | 'configured'
  | 'unconfigured'
  | 'unknown'
const zh = {
  deadline: {
    scheduled: '未开始',
    normal: '正常',
    near: '临近截止',
    due: '现在截止',
    overdue: '已逾期',
    completed: '已完成',
    cancelled: '已取消',
  } satisfies Record<DeadlineState, string>,
  ai: {
    checking: '正在检查',
    configured: '已配置',
    unconfigured: '尚未配置',
    unknown: '暂时无法读取配置状态',
  } satisfies Record<AIConfigState, string>,
  status: {
    todo: '待办',
    in_progress: '进行中',
    completed: '已完成',
    cancelled: '已取消',
  },
  priority: { low: '低优先', medium: '普通', high: '高优先' },
}
const en: typeof zh = {
  deadline: {
    scheduled: 'Not started',
    normal: 'On track',
    near: 'Due soon',
    due: 'Due now',
    overdue: 'Overdue',
    completed: 'Completed',
    cancelled: 'Cancelled',
  },
  ai: {
    checking: 'Checking',
    configured: 'Configured',
    unconfigured: 'Not configured',
    unknown: 'Configuration status unavailable',
  },
  status: {
    todo: 'To do',
    in_progress: 'In progress',
    completed: 'Completed',
    cancelled: 'Cancelled',
  },
  priority: { low: 'Low', medium: 'Normal', high: 'High' },
}
export function labelsFor(locale: string) {
  return locale.toLowerCase().startsWith('en') ? en : zh
}
export const labels = labelsFor(
  typeof document === 'undefined' ? 'zh-CN' : document.documentElement.lang,
)
