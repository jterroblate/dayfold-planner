import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { previewSchedule } from '../planning/schedule.mjs'
import { ApiError, fields, instant, textField } from './validation.mjs'

const PREVIEW_TTL_MS = 5 * 60_000
const DOMAIN = 'planner.schedule.preview.v1:'
const previewFields = [
  'taskId', 'from', 'to', 'timezone', 'minutes', 'dayStartHour',
  'dayEndHour', 'blockMinutes', 'weekdaysOnly', 'spreadAcrossDays',
]

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
}

const fingerprint = (value) => createHash('sha256')
  .update(JSON.stringify(canonical(value))).digest('hex')
const sign = (payload, signingKey) => createHmac('sha256', signingKey)
  .update(DOMAIN + payload).digest('base64url')
const stale = () => {
  throw new ApiError(409, 'STALE_PREVIEW', '候选日程已变化或预览已过期，请重新预览并确认')
}

function taskSnapshot(task) {
  return Object.fromEntries([
    'id', 'version', 'status', 'startAt', 'dueAt', 'estimateMinutes', 'progress',
  ].map((key) => [key, task[key]]))
}

// Match the planner's effective budget window. Unrelated events do not invalidate
// approval, while added/removed/moved linked blocks must invalidate it even when
// the task itself still has the same version.
function linkedBudgetFingerprint(task, events, options, previewAt) {
  const start = Math.max(Date.parse(options.from), previewAt, task.startAt ? Date.parse(task.startAt) : 0)
  const end = Math.min(Date.parse(options.to), task.dueAt ? Date.parse(task.dueAt) : Infinity)
  return fingerprint(events
    .filter((event) => event.taskId === task.id && Date.parse(event.endAt) > start && Date.parse(event.startAt) < end)
    .map(({ id, taskId, startAt, endAt }) => ({ id, taskId, startAt, endAt }))
    .sort((a, b) => a.id.localeCompare(b.id)))
}

function readToken(token, signingKey, actor, now) {
  if (typeof token !== 'string' || token.length > 16_384) stale()
  const parts = token.split('.')
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[1])) stale()
  const expected = Buffer.from(sign(parts[0], signingKey))
  const actual = Buffer.from(parts[1])
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) stale()
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    stale()
  }
  if (
    payload?.action !== 'schedule.apply' || payload.actor !== actor ||
    !Number.isSafeInteger(payload.previewAt) || !Number.isSafeInteger(payload.expiresAt) ||
    payload.expiresAt !== payload.previewAt + PREVIEW_TTL_MS ||
    now < payload.previewAt || now >= payload.expiresAt
  ) stale()
  return payload
}

/** Caller reads the task, settings and events in one database transaction. */
export function createSchedulePreview({ single, filterEvents, getSettings, signingKey, actor, now }, body) {
  fields(body, previewFields)
  textField(body.taskId, '任务 ID', 120, true)
  const settings = getSettings()
  const options = {
    ...body,
    from: instant(body.from, '起点'),
    to: instant(body.to, '终点'),
    timezone: body.timezone ?? settings.timezone,
  }
  textField(options.timezone, '时区', 100, true)
  const task = single('tasks', body.taskId)
  const events = filterEvents(new URLSearchParams())
  const plan = previewSchedule(task, events, options, now)
  const snapshot = {
    action: 'schedule.apply', actor, previewAt: now, expiresAt: now + PREVIEW_TTL_MS,
    task: taskSnapshot(task), settingsTimezone: settings.timezone, options,
    linkedBudget: linkedBudgetFingerprint(task, events, options, now),
    requestedMinutes: plan.requestedMinutes,
    events: fingerprint(plan.events),
  }
  const payload = Buffer.from(JSON.stringify(snapshot)).toString('base64url')
  return {
    ...plan,
    previewToken: payload + '.' + sign(payload, signingKey),
    previewExpiresAt: new Date(snapshot.expiresAt).toISOString(),
  }
}

/** Must run inside the same mutation transaction that inserts every event. */
export function verifySchedulePreview({ single, filterEvents, getSettings, signingKey, actor, now }, body) {
  const snapshot = readToken(body.previewToken, signingKey, actor, now)
  if (fingerprint(body.events) !== snapshot.events) stale()
  let task
  try {
    task = single('tasks', snapshot.task.id)
  } catch (error) {
    if (error.code === 'NOT_FOUND') stale()
    throw error
  }
  if (
    ['completed', 'cancelled'].includes(task.status) ||
    body.events.some((event) =>
      (task.startAt && event.startAt < task.startAt) ||
      (task.dueAt && event.endAt > task.dueAt))
  ) {
    throw new ApiError(409, 'STALE_PLAN', '任务状态或可安排时间已变化，请重新预览日程')
  }
  if (fingerprint(taskSnapshot(task)) !== fingerprint(snapshot.task) || getSettings().timezone !== snapshot.settingsTimezone) stale()
  const events = filterEvents(new URLSearchParams())
  if (linkedBudgetFingerprint(task, events, snapshot.options, snapshot.previewAt) !== snapshot.linkedBudget) stale()
  // Recompute demand with the preview's fixed clock, so normal passage of a few
  // seconds cannot alter the approved budget. Inserts still check live conflicts.
  const current = previewSchedule(task, events, snapshot.options, snapshot.previewAt)
  if (current.requestedMinutes !== snapshot.requestedMinutes) stale()
}
