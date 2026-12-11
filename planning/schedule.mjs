import { Temporal } from '@js-temporal/polyfill'

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_PLAN' })
}

function integer(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max)
    invalid(label + '超出范围')
  return value
}

function instant(value, label) {
  try {
    return Temporal.Instant.from(value).epochMilliseconds
  } catch {
    invalid(label + '需要包含时区的日期时间')
  }
}

const MINUTE = 60_000

function* freeBlocks(start, end, busy, blockMinutes) {
  function* split(left, right) {
    let cursor = Math.ceil(left / MINUTE) * MINUTE
    const last = Math.floor(right / MINUTE) * MINUTE
    while (cursor < last) {
      const finish = Math.min(cursor + blockMinutes * MINUTE, last)
      yield { start: cursor, end: finish }
      cursor = finish
    }
  }

  let cursor = start
  for (const interval of busy) {
    if (interval.end <= cursor) continue
    if (interval.start >= end) break
    yield* split(cursor, interval.start)
    cursor = Math.max(cursor, interval.end)
  }
  yield* split(cursor, end)
}

/** Fit open minutes of one task into local working hours, bounded by its deadline. */
export function previewSchedule(task, allEvents, body, now = Date.now()) {
  if (!task || ['cancelled', 'completed'].includes(task.status))
    invalid('请选择待完成任务')
  const zone = body.timezone ?? 'Asia/Shanghai'
  try {
    Temporal.Now.zonedDateTimeISO(zone)
  } catch {
    invalid('无效时区')
  }
  const start = Math.max(
    instant(body.from, '起点'),
    now,
    task.startAt ? instant(task.startAt, '任务开始时间') : 0,
  )
  const end = Math.min(
    instant(body.to, '终点'),
    task.dueAt ? instant(task.dueAt, '截止时间') : Infinity,
  )
  if (end <= start || end - start > 366 * 86400000)
    invalid('排程范围应在一年内，且截止时间晚于起点')
  const dayStart = integer(body.dayStartHour ?? 9, 0, 23, '每日开始时间')
  const dayEnd = integer(
    body.dayEndHour ?? 18,
    dayStart + 1,
    24,
    '每日结束时间',
  )
  const block = integer(body.blockMinutes ?? 60, 5, 720, '分段时长')
  const { weekdaysOnly = false, spreadAcrossDays = false } = body
  if (typeof weekdaysOnly !== 'boolean' || typeof spreadAcrossDays !== 'boolean')
    invalid('工作日与分散排程选项必须为布尔值')
  const busy = allEvents
    .map((e) => ({
      start: Date.parse(e.startAt),
      end: Date.parse(e.endAt),
      taskId: e.taskId,
    }))
    .filter((e) => e.end > start && e.start < end)
    .sort((a, b) => a.start - b.start)
  const allocated = busy
    .filter((e) => e.taskId === task.id)
    .reduce(
      (n, e) => n + (Math.min(end, e.end) - Math.max(start, e.start)) / 60000,
      0,
    )
  const estimate = task.estimateMinutes
  if (body.minutes == null && !estimate) invalid('请填写需要安排的分钟数')
  const requestedMinutes =
    body.minutes == null
      ? Math.max(0, Math.ceil(estimate * (1 - task.progress / 100) - allocated))
      : integer(body.minutes, 1, 10080, '预计用时')
  let remainingMinutes = requestedMinutes
  const events = []
  const laterRounds = []
  const needsBlock = () => remainingMinutes > 0 && events.length < 50

  function takeBlock(blocks) {
    const next = blocks.next()
    if (next.done) return false
    const { start: slotStart, end: slotEnd } = next.value
    const length = Math.min(remainingMinutes, (slotEnd - slotStart) / MINUTE)
    events.push({
      title: task.title,
      taskId: task.id,
      startAt: new Date(slotStart).toISOString(),
      endAt: new Date(slotStart + length * MINUTE).toISOString(),
    })
    remainingMinutes -= length
    return true
  }

  let date = Temporal.Instant.fromEpochMilliseconds(start)
    .toZonedDateTimeISO(zone)
    .toPlainDate()
  while (needsBlock()) {
    const open = date.toZonedDateTime({
      timeZone: zone,
      plainTime: { hour: dayStart },
    }).epochMilliseconds
    if (open >= end) break
    const tomorrow = date.add({ days: 1 })
    if (!weekdaysOnly || date.dayOfWeek <= 5) {
      const close = (dayEnd === 24 ? tomorrow : date).toZonedDateTime({
        timeZone: zone,
        plainTime: { hour: dayEnd % 24 },
      }).epochMilliseconds
      const blocks = freeBlocks(Math.max(start, open), Math.min(end, close), busy, block)
      if (spreadAcrossDays) {
        if (takeBlock(blocks)) laterRounds.push(blocks)
      } else {
        while (needsBlock()) {
          if (!takeBlock(blocks)) break
        }
      }
    }
    date = tomorrow
  }
  // Each date gets one free block per round until demand or capacity runs out.
  let activeDays = laterRounds
  while (activeDays.length && needsBlock()) {
    const nextRound = []
    for (const blocks of activeDays) {
      if (!needsBlock()) break
      if (takeBlock(blocks)) nextRound.push(blocks)
    }
    activeDays = nextRound
  }
  if (spreadAcrossDays) events.sort((a, b) => a.startAt.localeCompare(b.startAt))
  return { events, remainingMinutes, requestedMinutes, timezone: zone }
}
