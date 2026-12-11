import { createHmac } from 'node:crypto'
import { matches } from './db.mjs'
import {
  ApiError,
  fields,
  integer,
  invalid,
  textField,
  validatedEvent,
} from './validation.mjs'

function assertSnapshot(row, version) {
  integer(version, '版本号', 1, Number.MAX_SAFE_INTEGER)
  if (row.version !== version)
    throw new ApiError(412, 'STALE_VERSION', '所选记录已修改，请刷新后重新预览')
}

function confirmation(input, proposal, signingKey) {
  const previewToken = createHmac('sha256', signingKey)
    .update(JSON.stringify(proposal))
    .digest('hex')
  if (input.confirmed && !matches(input.previewToken, previewToken)) {
    throw new ApiError(409, 'STALE_PREVIEW', '请重新取得并确认当前预览')
  }
  return previewToken
}

function checkItems(input) {
  fields(input, ['items', 'confirmed', 'previewToken'])
  if (
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 100
  )
    invalid('每次可处理 1 至 100 条记录')
  if (typeof input.confirmed !== 'boolean')
    invalid('预览传 confirmed=false，确认后传 true')
}

export function batchDelete(
  { db, single, dispatch, actor, signingKey },
  input,
) {
  checkItems(input)
  const seen = new Set()
  const taskIds = [],
    eventIds = new Set()
  const items = input.items.map((item) => {
    fields(item, ['type', 'id', 'version'])
    if (!['task', 'event'].includes(item.type))
      invalid('记录类型必须是 task 或 event')
    textField(item.id, '记录 ID', 120, true)
    const key = item.type + ':' + item.id
    if (seen.has(key)) invalid('所选记录重复')
    seen.add(key)
    const row = single(item.type === 'event' ? 'events' : 'tasks', item.id)
    assertSnapshot(row, item.version)
    if (item.type === 'event') eventIds.add(row.id)
    else taskIds.push(row.id)
    return {
      type: item.type,
      id: row.id,
      title: row.title,
      version: row.version,
    }
  })
  const lookup = db.prepare(
    'SELECT id,title,version,taskId FROM events WHERE taskId=? ORDER BY id',
  )
  const detachedEvents = taskIds
    .flatMap((id) => lookup.all(id))
    .filter((event) => !eventIds.has(event.id))
  const previewToken = confirmation(
    input,
    { action: 'delete', items, detachedEvents },
    signingKey,
  )
  if (input.confirmed) {
    for (const id of eventIds)
      dispatch('DELETE', '/events/' + id, null, {}, actor)
    for (const id of taskIds)
      dispatch('DELETE', '/tasks/' + id, null, {}, actor)
  }
  return { confirmed: input.confirmed, items, detachedEvents, previewToken }
}

export function batchReschedule(
  { db, single, actor, signingKey, audit },
  input,
) {
  checkItems(input)
  const selected = new Set()
  const proposals = input.items.map((item) => {
    fields(item, ['id', 'version', 'startAt', 'endAt'])
    textField(item.id, '日程 ID', 120, true)
    if (selected.has(item.id)) invalid('日程 ID 重复')
    selected.add(item.id)
    const previous = single('events', item.id)
    assertSnapshot(previous, item.version)
    return validatedEvent(
      { startAt: item.startAt, endAt: item.endAt },
      previous,
    )
  })
  const overlaps = (a, b) => a.startAt < b.endAt && b.startAt < a.endAt
  const outside = db.prepare('SELECT * FROM events WHERE startAt<? AND endAt>?')
  for (let i = 0; i < proposals.length; i++) {
    const event = proposals[i]
    const busy = outside
      .all(event.endAt, event.startAt)
      .filter((row) => !selected.has(row.id))
    busy.push(
      ...proposals.slice(0, i).filter((other) => overlaps(event, other)),
    )
    if (busy.length)
      throw new ApiError(409, 'TIME_CONFLICT', '候选安排包含时间冲突', busy)
  }
  const previewToken = confirmation(
    input,
    { action: 'reschedule', proposals },
    signingKey,
  )
  if (!input.confirmed)
    return { confirmed: false, events: proposals, previewToken }
  const update = db.prepare(
    'UPDATE events SET startAt=?,endAt=?,updatedAt=?,version=version+1 WHERE id=?',
  )
  const stamp = new Date().toISOString()
  const events = proposals.map((row) => {
    update.run(row.startAt, row.endAt, stamp, row.id)
    audit(db, actor, 'events.reschedule', row.id, row.title)
    return single('events', row.id)
  })
  return { confirmed: true, events, previewToken }
}
