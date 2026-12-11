import { Temporal } from '@js-temporal/polyfill'
import { labels, type DeadlineState } from './status-labels'
export type Status = 'todo' | 'in_progress' | 'completed' | 'cancelled'
export type Priority = 'low' | 'medium' | 'high'
export type Task = {
  id: string
  version?: number
  title: string
  description: string
  startAt: string | null
  dueAt: string | null
  priority: Priority
  status: Status
  progress: number
  estimateMinutes: number | null
  tags: string[]
  project: string
  reminderMinutes: number | null
  startReminderMinutes?: number | null
  createdAt: string
  updatedAt: string
  sortOrder?: number
}
export type CalendarEvent = {
  id: string
  version?: number
  title: string
  description: string
  startAt: string
  endAt: string
  reminderMinutes?: number | null
  taskId: string | null
  createdAt: string
  updatedAt: string
}
export type Settings = {
  urgentDays: number
  theme: 'light' | 'dark' | 'system'
  timezone: string
}
export type Page =
  | 'today'
  | 'inbox'
  | 'tasks'
  | 'calendar'
  | 'deadlines'
  | 'projects'
  | 'settings'
export type Editor =
  | { kind: 'task'; value?: Partial<Task>; note?: string }
  | {
      kind: 'event'
      value?: Partial<CalendarEvent>
      note?: string
      linkNewTask?: boolean
    }
export const statusNames: Record<Status, string> = labels.status
export const priorityNames: Record<Priority, string> = labels.priority
export const active = (task: Task) =>
  task.status !== 'completed' && task.status !== 'cancelled'
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
    public details?: unknown,
  ) {
    super(message)
  }
}
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  version?: number,
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (location.protocol === 'https:' &&
      ['ngrok-free.app', 'ngrok-free.dev', 'ngrok.app', 'ngrok.dev', 'ngrok.io']
        .some((host) => location.hostname === host || location.hostname.endsWith('.' + host)))
    headers['ngrok-skip-browser-warning'] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (key) headers['Idempotency-Key'] = key
  if (version !== undefined)
    headers['If-Match'] =
      String.fromCharCode(34) + version + String.fromCharCode(34)
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 20000)
  let res: Response
  try {
    res = await fetch('/api/v1/' + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await res.text()
    let data: { error?: string; code?: string; details?: unknown } | undefined
    try {
      data = text ? JSON.parse(text) : undefined
    } catch {
      // A proxy's HTML error page must not leak JSON parser errors into the UI.
    }
    if (res.status === 401 && path !== 'login')
      window.dispatchEvent(new Event('session-expired'))
    if (!res.ok)
      throw new ApiError(
        typeof data?.error === 'string'
          ? data.error
          : res.status === 401
            ? '登录已过期，请重新登录。草稿会保留在当前窗口。'
            : '工作台暂时无法连接（' + res.status + '），请稍后重试。',
        res.status,
        data?.code || 'HTTP_ERROR',
        data?.details,
      )
    if (text && data === undefined)
      throw new ApiError('未收到完整结果，请重新核实。', 0, 'INVALID_RESPONSE')
    if (['POST', 'PATCH', 'DELETE'].includes(method) && res.headers.has('X-Workspace-Revision') && !['conflicts', 'login', 'logout', 'language/parse', 'schedule/preview'].includes(path) && !(path.startsWith('batch/') && (body as { confirmed?: boolean } | undefined)?.confirmed === false))
      window.dispatchEvent(new CustomEvent('workspace-committed', { detail: { revision: Number(res.headers.get('X-Workspace-Revision')), updatedAt: res.headers.get('X-Workspace-UpdatedAt') } }))
    return data as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(
      controller.signal.aborted
        ? '等待工作台响应超时，请检查连接后重试。'
        : '网络连接中断，请检查连接后重试。',
      0,
      controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
    )
  } finally {
    clearTimeout(timeout)
  }
}
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : '操作失败，请重试'
export const pad = (n: number) => String(n).padStart(2, '0')
const formats = new Map<string, Intl.DateTimeFormat>()
export function wallDate(value: string | Date | number, zone: string) {
  let format = formats.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formats.set(zone, format)
  }
  return format.format(new Date(value)).replace(' ', 'T')
}
export function toISO(wall: string, zone: string) {
  if (!wall) return null
  const desired = Date.parse(wall + 'Z')
  let timestamp = desired
  for (let i = 0; i < 4; i++) {
    const guess = wallDate(timestamp, zone)
    if (guess === wall) return new Date(timestamp).toISOString()
    timestamp += desired - Date.parse(guess + 'Z')
  }
  throw new Error('该时区不存在这个本地时间，请重新选择。')
}
export const dayOf = (value: string | Date | number, zone: string) =>
  wallDate(value, zone).slice(0, 10)
export const timeOf = (value: string | Date | number, zone: string) =>
  wallDate(value, zone).slice(11)
export function dayKey(date: Date) {
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate())
  )
}
export function addDay(day: string, n: number) {
  const d = new Date(day + 'T12:00')
  d.setDate(d.getDate() + n)
  return dayKey(d)
}
export function addMonth(day: string, n: number) {
  const d = new Date(day + 'T12:00')
  const old = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(old, last))
  return dayKey(d)
}
export function weekStart(day: string) {
  return addDay(day, -((new Date(day + 'T12:00').getDay() + 6) % 7))
}
export function weekDays(day: string) {
  const first = weekStart(day)
  return Array.from({ length: 7 }, (_, i) => addDay(first, i))
}
export function monthDays(day: string) {
  const first = weekStart(day.slice(0, 7) + '-01')
  const last = addDay(addMonth(day.slice(0, 7) + '-01', 1), -1)
  const cells =
    Math.round(
      (new Date(weekStart(last) + 'T12:00Z').valueOf() -
        new Date(first + 'T12:00Z').valueOf()) /
        86400000,
    ) + 7
  return Array.from({ length: cells }, (_, i) => addDay(first, i))
}
export const shortDay = (day: string) =>
  Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日'
export const weekday = (day: string) =>
  '星期' + '日一二三四五六'[new Date(day + 'T12:00').getDay()]
export function startOfDay(day: string, zone: string) {
  const first = Temporal.PlainDate.from(day).toZonedDateTime(zone)
  return new Date(first.epochMilliseconds).toISOString()
}
export function eventsOn(events: CalendarEvent[], day: string, zone: string) {
  const start = startOfDay(day, zone),
    end = startOfDay(addDay(day, 1), zone)
  return events
    .filter((e) => e.startAt < end && e.endAt > start)
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
}
export function durationLabel(ms: number) {
  if (ms <= 0) return '0 分钟'
  const minutes = Math.floor(ms / 60000)
  if (!minutes) return '不足 1 分钟'
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60),
    spare = minutes % 60
  return [
    days ? days + ' 天' : '',
    hours ? hours + ' 小时' : '',
    spare ? spare + ' 分钟' : '',
  ]
    .filter(Boolean)
    .join(' ')
}
export function deadlineInfo(task: Task, now: number, urgentDays: number) {
  const end = Date.parse(task.dueAt!),
    start = Date.parse(task.startAt || task.createdAt)
  const left = end - now
  const ratio =
    end > start
      ? Math.max(0, Math.min(100, Math.round((100 * left) / (end - start))))
      : left > 0
        ? 100
        : 0
  const hours = Math.floor(Math.abs(left) / 3600000)
  const days = Math.floor(hours / 24),
    spare = hours % 24
  const duration =
    [days ? days + ' 天' : '', spare ? spare + ' 小时' : '']
      .filter(Boolean)
      .join(' ') || '不足 1 小时'
  let state: DeadlineState
  if (task.status === 'completed' || task.status === 'cancelled')
    state = task.status
  else if (left < 0) state = 'overdue'
  else if (left === 0) state = 'due'
  else if (task.startAt && now < start) state = 'scheduled'
  else if (left <= urgentDays * 86400000) state = 'near'
  else state = 'normal'
  const countdown =
    !active(task) || state === 'due'
      ? ''
      : (left < 0 ? '超出 ' : '剩余 ') + duration
  const tone = !active(task)
    ? 'muted'
    : left < 0
      ? 'red'
      : left <= urgentDays * 86400000
        ? 'amber'
        : 'green'
  return { ratio, countdown, tone, state }
}
export function readPage(): Page {
  const hash = location.hash.slice(1)
  return [
    'today',
    'inbox',
    'tasks',
    'calendar',
    'deadlines',
    'projects',
    'settings',
  ].includes(hash)
    ? (hash as Page)
    : 'today'
}
