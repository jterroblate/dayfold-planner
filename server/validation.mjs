export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    Object.assign(this, { status, code, details })
  }
}
export function invalid(message) {
  throw new ApiError(400, 'INVALID_INPUT', message)
}
export function record(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid('请提供 JSON 对象')
  return value
}
export function fields(body, allowed) {
  record(body)
  for (const key of Object.keys(body))
    if (!allowed.includes(key)) invalid('不支持的字段 ' + key)
}
export function textField(value, label, max, required = false) {
  if (typeof value !== 'string') invalid(label + '必须是文本')
  const result = value.trim()
  if ((required && !result) || result.length > max)
    invalid(label + '为空或超出长度限制')
  return result
}
export function integer(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    invalid(label + '超出允许的整数范围')
  return value
}
export function choice(value, label, options) {
  if (!options.includes(value)) invalid(label + '选项无效')
  return value
}
export function instant(value, label) {
  if (typeof value !== 'string') invalid(label + '必须包含日期、时间和时区')
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    )
  const epoch = Date.parse(value)
  if (!match || !Number.isFinite(epoch))
    invalid(label + '必须是带时区的 ISO 时间')
  const [, year, month, day, hours, minutes, seconds] = match
  const maxDay = new Date(Date.UTC(+year, +month, 0)).getUTCDate()
  if (
    +year < 1000 ||
    +month < 1 ||
    +month > 12 ||
    +day < 1 ||
    +day > maxDay ||
    +hours > 23 ||
    +minutes > 59 ||
    +(seconds || 0) > 59
  )
    invalid(label + '日期或时间无效')
  return new Date(epoch).toISOString()
}
export const statuses = ['todo', 'in_progress', 'completed', 'cancelled']
export function validatedTask(body, previous, sortOrder) {
  fields(body, [
    'title',
    'description',
    'startAt',
    'dueAt',
    'priority',
    'status',
    'progress',
    'estimateMinutes',
    'reminderMinutes',
    'startReminderMinutes',
    'tags',
    'project',
    'sortOrder',
  ])
  const value = {
    ...{
      description: '',
      startAt: null,
      dueAt: null,
      priority: 'medium',
      status: 'todo',
      progress: 0,
      estimateMinutes: null,
      reminderMinutes: null,
      startReminderMinutes: null,
      tags: [],
      project: '',
      sortOrder,
    },
    ...previous,
    ...body,
  }
  value.title = textField(value.title, '任务名称', 240, true)
  value.description = textField(value.description, '说明', 16000)
  value.project = textField(value.project, '项目', 240)
  for (const key of ['startAt', 'dueAt'])
    if (value[key] !== null) value[key] = instant(value[key], key)
  if (value.startAt && value.dueAt && value.startAt > value.dueAt)
    invalid('截止时间不能早于计划开始')
  choice(value.priority, '优先级', ['low', 'medium', 'high'])
  choice(value.status, '状态', statuses)
  integer(value.progress, '完成度', 0, 100)
  if (value.status === 'completed') value.progress = 100
  if (
    previous?.status === 'completed' &&
    body.status === 'todo' &&
    body.progress === undefined
  )
    value.progress = 0
  if (value.estimateMinutes !== null)
    integer(value.estimateMinutes, '预计工时', 0, 10_000_000)
  // An older database may contain an inert offset with no deadline.
  // Clear it on edit unless this request explicitly asks to schedule it.
  if (!value.dueAt && body.reminderMinutes === undefined) value.reminderMinutes = null
  if (value.reminderMinutes !== null) {
    integer(value.reminderMinutes, '提醒', -43200, 43200)
    if (!value.dueAt) invalid('截止提醒需要 dueAt。仅在某个时刻提醒请设置 startAt 和 startReminderMinutes。')
  }
  if (body.startAt === null && body.startReminderMinutes === undefined)
    value.startReminderMinutes = null
  if (value.startReminderMinutes !== null) {
    integer(value.startReminderMinutes, '开始提醒', 0, 43200)
    if (!value.startAt) invalid('请先设置任务的计划开始时间')
  }
  integer(value.sortOrder, '排序', -2147483648, 2147483647)
  if (!Array.isArray(value.tags) || value.tags.length > 32)
    invalid('标签最多 32 项')
  value.tags = [
    ...new Set(value.tags.map((tag) => textField(tag, '标签', 100, true))),
  ]
  return value
}
export function validatedEvent(body, previous) {
  fields(body, [
    'title',
    'description',
    'startAt',
    'endAt',
    'taskId',
    'allowConflict',
    'reminderMinutes',
  ])
  const value = {
    description: '',
    taskId: null,
    reminderMinutes: null,
    ...previous,
    ...body,
  }
  value.title = textField(value.title, '日程名称', 240, true)
  value.description = textField(value.description, '说明', 16000)
  value.startAt = instant(value.startAt, '开始时间')
  value.endAt = instant(value.endAt, '结束时间')
  if (value.endAt <= value.startAt) invalid('结束时间必须晚于开始时间')
  if (value.taskId !== null) textField(value.taskId, '任务 ID', 120, true)
  if (value.reminderMinutes !== null)
    integer(value.reminderMinutes, '提醒', 0, 43200)
  if ('allowConflict' in body && typeof body.allowConflict !== 'boolean')
    invalid('allowConflict 必须为布尔值')
  return value
}
