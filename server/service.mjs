import { randomUUID } from 'node:crypto'
import { batchDelete, batchReschedule } from './batch.mjs'
import { createSchedulePreview, verifySchedulePreview } from './schedule-preview.mjs'
import {
  ApiError,
  invalid,
  textField,
  choice,
  fields,
  instant,
  integer,
  statuses,
  validatedTask,
  validatedEvent,
} from './validation.mjs'
import { transaction, hash } from './db.mjs'

const taskColumns = [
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
]
const eventColumns = [
  'title',
  'description',
  'startAt',
  'endAt',
  'taskId',
  'reminderMinutes',
]
const decodeTask = (row) => row && { ...row, tags: JSON.parse(row.tags) }
const now = () => new Date().toISOString()
const notFound = () => {
  throw new ApiError(404, 'NOT_FOUND', '未找到这条记录')
}
export function log(db, actor, action, entityId, summary, outcome = 'success') {
  db.prepare(
    'INSERT INTO logs (createdAt,actor,action,entityId,summary,outcome) VALUES (?,?,?,?,?,?)',
  ).run(now(), actor, action, entityId, summary, outcome)
}

export function service(db, signingKey, { clock = Date.now } = {}) {
  function single(table, id) {
    const row = db.prepare('SELECT * FROM ' + table + ' WHERE id = ?').get(id)
    if (!row) notFound()
    return table === 'tasks' ? decodeTask(row) : row
  }

  function overlap(startAt, endAt, excludeId) {
    return db
      .prepare(
        'SELECT * FROM events WHERE startAt < ? AND endAt > ? AND id != ? ORDER BY startAt',
      )
      .all(endAt, startAt, excludeId ?? '')
  }

  function save(table, input, previous, actor) {
    const columns = table === 'tasks' ? taskColumns : eventColumns
    let value
    if (table === 'tasks') {
      const order =
        previous?.sortOrder ??
        db
          .prepare(
            'SELECT MIN(COALESCE(MAX(sortOrder),0)+1,2147483647) AS n FROM tasks',
          )
          .get().n
      value = validatedTask(input, previous, order)
    } else {
      value = validatedEvent(input, previous)
      if (
        value.taskId &&
        !db.prepare('SELECT 1 FROM tasks WHERE id=?').get(value.taskId)
      )
        invalid('关联任务不存在')
      const timingChanged =
        !previous ||
        previous.startAt !== value.startAt ||
        previous.endAt !== value.endAt
      if (timingChanged && !input.allowConflict) {
        const found = overlap(value.startAt, value.endAt, previous?.id)
        if (found.length)
          throw new ApiError(409, 'TIME_CONFLICT', '与已有日程时间重叠', found)
      }
    }
    const id = previous?.id ?? randomUUID()
    const current = now()
    const values = columns.map((key) =>
      key === 'tags' ? JSON.stringify(value.tags) : value[key],
    )
    if (previous) {
      db.prepare(
        'UPDATE ' +
          table +
          ' SET ' +
          columns.map((key) => key + '=?').join(',') +
          ', updatedAt=?,version=version+1 WHERE id=?',
      ).run(...values, current, id)
    } else {
      const names = ['id', 'createdAt', 'updatedAt', ...columns]
      db.prepare(
        'INSERT INTO ' +
          table +
          ' (' +
          names.join(',') +
          ') VALUES (' +
          names.map(() => '?').join(',') +
          ')',
      ).run(id, current, current, ...values)
    }
    log(db, actor, table + (previous ? '.update' : '.create'), id, value.title)
    return single(table, id)
  }

  function filterTasks(query) {
    const params = []
    const clauses = []
    if (query.has('status')) {
      clauses.push('status=?')
      params.push(choice(query.get('status'), '状态', statuses))
    }
    if (query.has('project')) {
      clauses.push('project=?')
      params.push(query.get('project'))
    }
    if (query.has('q')) {
      clauses.push(
        "(instr(lower(title||' '||description||' '||project||' '||tags),lower(?))>0)",
      )
      params.push(query.get('q'))
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''
    return db
      .prepare(
        'SELECT * FROM tasks' + where + ' ORDER BY sortOrder,createdAt,id',
      )
      .all(...params)
      .map(decodeTask)
  }

  function filterEvents(query) {
    const clauses = []
    const params = []
    let from, to
    if (query.has('from')) {
      from = instant(query.get('from'), '起点')
      clauses.push('endAt>?')
      params.push(from)
    }
    if (query.has('to')) {
      to = instant(query.get('to'), '终点')
      clauses.push('startAt<?')
      params.push(to)
    }
    if (from && to && to <= from) invalid('终点必须晚于起点')
    if (query.has('taskId')) {
      clauses.push('taskId=?')
      params.push(query.get('taskId'))
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''
    return db
      .prepare('SELECT * FROM events' + where + ' ORDER BY startAt,id')
      .all(...params)
  }

  function getSettings() {
    return db
      .prepare('SELECT urgentDays,theme,timezone FROM settings WHERE id=1')
      .get()
  }
  function updateSettings(input, actor) {
    fields(input, ['urgentDays', 'theme', 'timezone'])
    const value = { ...getSettings(), ...input }
    integer(value.urgentDays, '临期天数', 0, 365)
    choice(value.theme, '主题', ['light', 'dark', 'system'])
    textField(value.timezone, '时区', 100, true)
    try {
      new Intl.DateTimeFormat('zh-CN', { timeZone: value.timezone })
    } catch {
      invalid('请输入 IANA 时区名称')
    }
    db.prepare(
      'UPDATE settings SET urgentDays=?,theme=?,timezone=? WHERE id=1',
    ).run(value.urgentDays, value.theme, value.timezone)
    log(db, actor, 'settings.update', null, '更新个人偏好')
    return value
  }

  function scheduleContext(actor) {
    return { single, filterEvents, getSettings, signingKey, actor, now: clock() }
  }

  function previewSchedule(body, actor) {
    return createSchedulePreview(scheduleContext(actor), body)
  }

  function dispatch(method, path, query, body, actor, ifMatch) {
    const match = /^\/(tasks|events)(?:\/([^/]+))?$/.exec(path)
    if (method === 'POST' && path === '/events/with-task') {
      fields(body, ['task', 'event'])
      if (!body.task || !body.event || Object.hasOwn(body.event, 'taskId')) {
        invalid('请提供新任务与日程，无需指定 taskId')
      }
      // The enclosing runMutation transaction commits the new task and its first block together.
      const task = save('tasks', body.task, null, actor)
      const event = save(
        'events',
        { ...body.event, taskId: task.id },
        null,
        actor,
      )
      return { task, event }
    }
    if (method === 'POST' && path === '/batch/delete')
      return batchDelete({ db, single, dispatch, actor, signingKey }, body)
    if (method === 'POST' && path === '/batch/reschedule')
      return batchReschedule(
        { db, single, actor, signingKey, audit: log },
        body,
      )
    if (method === 'POST' && path === '/tasks/reorder') {
      fields(body, ['ids'])
      if (
        !Array.isArray(body.ids) ||
        body.ids.some((id) => typeof id !== 'string')
      )
        invalid('请提供任务 ID 列表')
      const ids = new Set(body.ids)
      const existing = db.prepare('SELECT id FROM tasks').all()
      if (
        ids.size !== body.ids.length ||
        existing.length !== ids.size ||
        existing.some((task) => !ids.has(task.id))
      ) {
        throw new ApiError(
          409,
          'STALE_ORDER',
          '任务列表已变化，请刷新后重新排序',
        )
      }
      const move = db.prepare(
        'UPDATE tasks SET sortOrder=?,updatedAt=?,version=version+1 WHERE id=? AND sortOrder!=?',
      )
      const stamp = now()
      body.ids.forEach((id, index) => move.run(index + 1, stamp, id, index + 1))
      log(db, actor, 'tasks.reorder', null, '调整任务顺序')
      return filterTasks(new URLSearchParams())
    }
    if (method === 'POST' && path === '/schedule/preview')
      return previewSchedule(body, actor)
    if (method === 'POST' && ['/events/batch', '/schedule/apply'].includes(path)) {
      fields(body, path === '/schedule/apply' ? ['events', 'confirmed', 'previewToken'] : ['events', 'confirmed'])
      if (body.confirmed !== true)
        throw new ApiError(409, 'CONFIRMATION_REQUIRED', '请先确认候选日程')
      if (
        !Array.isArray(body.events) ||
        !body.events.length ||
        body.events.length > 100
      )
        invalid('每次可安排 1 至 100 段日程')
      if (path === '/schedule/apply')
        verifySchedulePreview(scheduleContext(actor), body)
      return body.events.map((input) => {
        if (path === '/schedule/apply' && input?.allowConflict)
          invalid('请重新预览无冲突的候选时间块')
        return save('events', input, null, actor)
      })
    }
    if (match) {
      const [, table, id] = match
      if (!id) {
        if (method === 'GET')
          return table === 'tasks' ? filterTasks(query) : filterEvents(query)
        if (method === 'POST') return save(table, body, null, actor)
      } else {
        const existing = single(table, id)
        if (method === 'GET') return existing
        if (ifMatch && ifMatch !== '"' + existing.version + '"')
          throw new ApiError(412, 'STALE_VERSION', '这条记录已更新，请重新加载')
        if (method === 'PATCH') return save(table, body, existing, actor)
        if (method === 'DELETE') {
          if (table === 'tasks') {
            // Preserve the user's time blocks, and mark the detached events as edited.
            db.prepare(
              'UPDATE events SET taskId=NULL,updatedAt=?,version=version+1 WHERE taskId=?',
            ).run(now(), id)
          }
          db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(id)
          log(db, actor, table + '.delete', id, existing.title)
          return { deleted: true }
        }
      }
    }
    if (method === 'POST' && path === '/conflicts') {
      fields(body, ['startAt', 'endAt', 'excludeId'])
      const start = instant(body.startAt, '开始时间'),
        end = instant(body.endAt, '结束时间')
      if (end <= start) invalid('结束时间必须晚于开始时间')
      if (body.excludeId != null)
        textField(body.excludeId, '排除 ID', 120, true)
      return overlap(start, end, body.excludeId)
    }
    if (method === 'GET' && path === '/deadlines')
      return db
        .prepare(
          'SELECT * FROM tasks WHERE dueAt IS NOT NULL ORDER BY dueAt,id',
        )
        .all()
        .map(decodeTask)
    if (method === 'GET' && path === '/logs')
      return db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 300').all()
    if (path === '/settings' && method === 'GET') return getSettings()
    if (path === '/settings' && method === 'PATCH')
      return updateSettings(body, actor)
    notFound()
  }

  return { single, filterEvents, getSettings, previewSchedule, dispatch }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  )
}
export function runMutation(
  db,
  { method, path, body, actor, key, ifMatch },
  fn,
) {
  if (key !== undefined) textField(key, '幂等键', 200, true)
  const fingerprint = hash(
    JSON.stringify([method, path, canonical(body), ifMatch ?? '']),
  )
  try {
    return transaction(db, () => {
      if (key) {
        const row = db
          .prepare(
            'SELECT fingerprint,response FROM requests WHERE actor=? AND key=?',
          )
          .get(actor, key)
        if (row && row.fingerprint !== fingerprint)
          throw new ApiError(
            409,
            'IDEMPOTENCY_CONFLICT',
            '该幂等键已用于另一项操作',
          )
        if (row) return JSON.parse(row.response)
      }
      const result = fn()
      if (key)
        db.prepare('INSERT INTO requests VALUES (?,?,?,?)').run(
          actor,
          key,
          fingerprint,
          JSON.stringify(result),
        )
      return result
    })
  } catch (error) {
    if (error instanceof ApiError)
      log(db, actor, method + ' ' + path, null, error.message, 'failure')
    throw error
  }
}
