import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { captureInputSchema } from '../planning/capture.mjs'

const id = z.string().min(1).max(128)
const instant = z.iso
  .datetime({ offset: true })
  .describe('带时区偏移或 Z 的 ISO 8601 时间')
const requestId = z
  .string()
  .regex(/^[a-zA-Z0-9_.:-]{1,128}$/)
  .describe(
    '为本次用户操作生成唯一标识（例如 UUID），发生超时或重试时沿用原值。',
  )
const version = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    '最近读取记录的 version。传入后若记录已变化，返回 412，重新查询再提交。',
  )
const title = z.string().trim().min(1)
const status = z.enum(['todo', 'in_progress', 'completed', 'cancelled'])
const priority = z.enum(['low', 'medium', 'high'])
const taskFields = {
  title,
  description: z.string().optional(),
  startAt: instant.nullable().optional(),
  dueAt: instant.nullable().optional(),
  priority: priority.optional(),
  status: status.optional(),
  progress: z.number().int().min(0).max(100).optional(),
  estimateMinutes: z.number().int().nonnegative().nullable().optional(),
  startReminderMinutes: z.number().int().min(0).max(43200).nullable().optional()
    .describe('提前多少分钟提醒任务开始。需要 startAt；0 表示开始时，null 表示关闭。'),
  tags: z.array(z.string().trim().min(1)).optional(),
  project: z.string().optional(),
  sortOrder: z.number().int().optional(),
  reminderMinutes: z
    .number()
    .int()
    .min(-43200)
    .max(43200)
    .nullable()
    .optional()
    .describe('相对于 dueAt 的截止提醒，需要截止时间。正数提前，0 到点，负数逾期后，null 关闭。'),
}
const eventFields = {
  title,
  description: z.string().optional(),
  startAt: instant,
  endAt: instant,
  taskId: id.nullable().optional(),
  reminderMinutes: z.number().int().min(0).max(43200).nullable().optional()
    .describe('相对于日程 startAt 的提醒。正数为提前分钟，0 到点，null 关闭。'),
}
const taskChanges = z
  .strictObject(taskFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, '至少修改一个字段')
const eventChanges = z
  .strictObject(eventFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, '至少修改一个字段')
const allowConflict = z
  .boolean()
  .optional()
  .describe('已向用户说明冲突并获得同意后，才可设为 true。')
const timeRange = { from: instant, to: instant }
const onlyAfterConfirmation = z
  .literal(true)
  .describe('先向用户展示具体时间块并获得确认。')
const previewToken = z
  .string()
  .min(1)
  .describe('对应预览返回的 previewToken，原样传回。过期或数据变化时必须重新预览并确认。')

function endpoint(path, query = {}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value)
  }
  return params.size ? path + '?' + params.toString() : path
}

function apiClient({
  apiBaseUrl,
  token,
  clientName = 'MCP',
  trustedListener = false,
}) {
  const base = new URL(apiBaseUrl)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && (loopback || trustedListener)))
  ) {
    throw new Error('API 地址必须使用 HTTPS，或使用本机回环 HTTP 地址')
  }
  if (!token) throw new Error('需要 PLANNER_TOKEN 或本机凭据')
  const origin = base.href.replace(/\/$/, '')

  return async function request(method, path, body, key, version) {
    const headers = {
      Authorization: 'Bearer ' + token,
      'X-Planner-Client': clientName,
      Accept: 'application/json',
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (version !== undefined) headers['If-Match'] = '"' + version + '"'
    if (key) headers['Idempotency-Key'] = key
    const response = await fetch(origin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    const payload = await response.json()
    if (!response.ok) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({ status: response.status, ...payload }),
          },
        ],
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
  }
}

export function createPlannerMcp(config) {
  const api = apiClient(config)
  const server = new McpServer(
    { name: 'personal-planner', version: '1.0.2' },
    {
      instructions:
        '相对时间先用 get_context 查询工作台时区和当前时间。查询真实数据以定位记录。给任务设置截止时间时，只有明确要求安排工作才创建日程。用户说“到点提醒我”可以调用 create_reminder；若是已有任务或日程，更新它的提醒。批量排程先预览并向用户确认。收到成功结果才报告写入；提醒保存后说明通知渠道与投递条件。',
    },
  )
  function register(
    name,
    description,
    shape,
    callback,
    { write = false, destructive = false } = {},
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: z.strictObject(shape),
        annotations: {
          readOnlyHint: !write,
          destructiveHint: destructive,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      callback,
    )
  }

  register(
    'get_context',
    '查询服务端当前时间、用户时区、临期阈值，以及 Mac 提醒投递服务的运行状态、检查间隔和权限确认情况。',
    {},
    () => api('GET', '/context'),
  )
  register(
    'resolve_capture',
    '只读核对截图或转述中提取的安排，按原消息日期和工作台时区解析相对日期；不接收图片、不保存记录。先 get_context，再提取必要字段。needs_clarification 时只问必要信息；ready 仍需核对用户本次录入意图、原记录和冲突，再用相应写入工具。',
    captureInputSchema.shape,
    (args) => api('POST', '/capture/resolve', args),
  )
  register(
    'list_tasks',
    '按关键词、状态或项目查询真实任务。',
    {
      q: z.string().optional(),
      status: status.optional(),
      project: z.string().optional(),
    },
    (args) => api('GET', endpoint('/tasks', args)),
  )
  register('get_task', '按 ID 查询一条任务及其当前状态。', { id }, (args) =>
    api('GET', '/tasks/' + encodeURIComponent(args.id)),
  )
  register(
    'create_task',
    '创建待办。开始提醒使用 startAt 和 startReminderMinutes，截止提醒使用 dueAt 和 reminderMinutes。日历单独安排。',
    {
      ...taskFields,
      requestId,
    },
    ({ requestId: key, ...body }) => api('POST', '/tasks', body, key),
    { write: true },
  )
  register(
    'create_reminder',
    '按明确时刻创建一次性提醒，例如“明天九点提醒我交材料”。使用工作台时区；以任务开始提醒保存，无需截止时间或日程时长。返回保存结果和 Mac 通知渠道当前状态。',
    { title, at: instant.describe('提醒触发的日期、时刻和时区偏移。'), requestId },
    async ({ title, at, requestId: key }) => {
      const context = await api('GET', '/context')
      if (context.isError) return context
      const { notifications } = JSON.parse(context.content[0].text)
      const result = await api('POST', '/tasks', { title, startAt: at, startReminderMinutes: 0 }, key)
      if (result.isError) return result
      const task = JSON.parse(result.content[0].text)
      return { content: [{ type: 'text', text: JSON.stringify({
        taskId: task.id, title: task.title, remindAt: task.startAt, version: task.version,
        ruleState: 'saved', notifications,
        message: notifications.enabled
          ? '一次性提醒已保存。日程服务运行时会尝试发送 Mac 通知，是否显示取决于系统设置。'
          : '一次性提醒已保存。当前服务未启用 Mac 通知投递。',
      }) }] }
    },
    { write: true },
  )
  register(
    'update_task',
    '更新指定任务的部分字段。',
    { id, changes: taskChanges, requestId, version },
    (args) =>
      api(
        'PATCH',
        '/tasks/' + encodeURIComponent(args.id),
        args.changes,
        args.requestId,
        args.version,
      ),
    { write: true },
  )
  register(
    'complete_task',
    '将任务标为已完成并登记 100% 完成度。',
    { id, requestId, version },
    (args) =>
      api(
        'PATCH',
        '/tasks/' + encodeURIComponent(args.id),
        { status: 'completed', progress: 100 },
        args.requestId,
        args.version,
      ),
    { write: true },
  )
  register(
    'delete_task',
    '删除用户指定的一条任务。先核对任务 ID。',
    { id, requestId, version },
    (args) =>
      api(
        'DELETE',
        '/tasks/' + encodeURIComponent(args.id),
        undefined,
        args.requestId,
        args.version,
      ),
    { write: true, destructive: true },
  )
  register('get_deadlines', '按截止时间查询截止任务。', {}, () =>
    api('GET', '/deadlines'),
  )
  register(
    'list_events',
    '列出所有日程，或通过起止时间过滤。',
    {
      from: instant.optional(),
      to: instant.optional(),
      taskId: id.optional(),
    },
    (args) => api('GET', endpoint('/events', args)),
  )
  register('get_event', '按 ID 查询一个日程及其最新版本。', { id }, (args) =>
    api('GET', '/events/' + encodeURIComponent(args.id)),
  )
  register(
    'get_schedule',
    '查询与指定日期或时间段相交的日程。用用户时区当天零点至次日零点查询整天。',
    timeRange,
    (args) => api('GET', endpoint('/events', args)),
  )
  register(
    'check_conflicts',
    '查询与候选时间块重叠的日程。改期时可排除原日程。',
    {
      startAt: instant,
      endAt: instant,
      excludeId: id.optional(),
    },
    (args) => api('POST', '/conflicts', args),
  )
  register(
    'create_event',
    '创建有明确起止时间的日程，可关联一个已有任务。用 reminderMinutes 设置开始前提醒，0 表示到点提醒。',
    {
      ...eventFields,
      requestId,
      allowConflict,
    },
    ({ requestId: key, ...body }) => api('POST', '/events', body, key),
    { write: true },
  )
  register(
    'create_task_with_event',
    '同时创建一项新任务及其第一个关联时间块。两项一起保存，冲突时两项一起撤回。',
    {
      task: z.strictObject(taskFields),
      event: z.strictObject({ ...eventFields, allowConflict }).omit({ taskId: true }),
      requestId,
    },
    ({ requestId: key, ...body }) => api('POST', '/events/with-task', body, key),
    { write: true },
  )
  register(
    'update_event',
    '原地更新日程或更改时间，先定位原日程。',
    { id, changes: eventChanges, requestId, version, allowConflict },
    (args) =>
      api(
        'PATCH',
        '/events/' + encodeURIComponent(args.id),
        { ...args.changes, allowConflict: args.allowConflict },
        args.requestId,
        args.version,
      ),
    { write: true },
  )
  register(
    'delete_event',
    '删除用户指定的一条日程。先核对日程 ID。',
    { id, requestId, version },
    (args) =>
      api(
        'DELETE',
        '/events/' + encodeURIComponent(args.id),
        undefined,
        args.requestId,
        args.version,
      ),
    { write: true, destructive: true },
  )
  register(
    'preview_schedule',
    '根据已有任务、工时和空档提出多个候选时间块。此操作仅预览，返回有效五分钟的 previewToken；将原始 events 展示给用户确认。',
    {
      taskId: id,
      ...timeRange,
      dayStartHour: z.number().int().min(0).max(23).optional(),
      dayEndHour: z.number().int().min(1).max(24).optional(),
      weekdaysOnly: z.boolean().optional().describe('只安排用户时区的周一至周五，默认 false。'),
      spreadAcrossDays: z.boolean().optional().describe('多个日期轮流安排，每个有空日期先取一个时间块，默认 false。'),
      blockMinutes: z.number().int().positive().optional(),
      timezone: z.string().optional(),
      minutes: z.number().int().positive().optional(),
    },
    (args) => api('POST', '/schedule/preview', args),
  )
  register(
    'apply_schedule',
    '用户确认具体候选时间块后，一次性写入原始 events 与对应 previewToken。预览过期、任务或预算变化、发生冲突时，重新预览并再次确认；相同请求重试沿用 requestId。',
    {
      events: z.array(z.strictObject(eventFields)).min(1),
      previewToken,
      confirmed: onlyAfterConfirmation,
      requestId,
    },
    ({ requestId: key, ...body }) => api('POST', '/schedule/apply', body, key),
    { write: true },
  )
  // The preview token identifies the records and versions reviewed before confirmation.
  const currentVersion = z.number().int().positive()
  const records = z
    .array(
      z.strictObject({
        type: z.enum(['task', 'event']),
        id,
        version: currentVersion,
      }),
    )
    .min(1)
    .max(100)
  const shifts = z
    .array(
      z.strictObject({
        id,
        version: currentVersion,
        startAt: instant,
        endAt: instant,
      }),
    )
    .min(1)
    .max(100)
  const batchActions = [
    {
      suffix: 'batch_delete',
      path: '/batch/delete',
      items: records,
      intent: '批量删除任务或日程',
      destructive: true,
    },
    {
      suffix: 'batch_reschedule',
      path: '/batch/reschedule',
      items: shifts,
      intent: '批量调整日程时间',
      destructive: true,
    },
  ]
  for (const action of batchActions) {
    register(
      'preview_' + action.suffix,
      '预览' + action.intent + '，返回影响范围与确认凭据。',
      { items: action.items },
      ({ items }) => api('POST', action.path, { items, confirmed: false }),
    )
    register(
      'apply_' + action.suffix,
      '用户审阅预览并确认后' +
        action.intent +
        '。使用原始 items、版本与确认凭据。',
      {
        items: action.items,
        previewToken,
        confirmed: z.literal(true),
        requestId,
      },
      ({ requestId: key, ...body }) => api('POST', action.path, body, key),
      { write: true, destructive: action.destructive },
    )
  }
  return server
}
