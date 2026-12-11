import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
const run = promisify(execFile)
const DAY = 86_400_000
export const notificationPollSeconds = 30
const notification = [
  'on run argv',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  'end run',
].join('\n')

export function dueNotifications(tasks, events, now) {
  const result = []
  function collect(items, type, dateField, minutesField, label) {
    for (const item of items) {
      const minutes = item[minutesField]
      if (
        minutes == null ||
        ['completed', 'cancelled'].includes(item.status)
      )
        continue
      const at = Date.parse(item[dateField])
      const due = at - minutes * 60_000
      if (!Number.isFinite(due) || due > now || now - due >= DAY) continue
      if (type === 'event' && Date.parse(item.endAt) <= now) continue
      if (type === 'task-start' && item.dueAt && Date.parse(item.dueAt) <= now) continue
      result.push({
        key: [type, item.id, at, minutes].join('/'),
        label: type === 'task' && minutes < 0 ? '任务已逾期' : label,
        title: item.title,
      })
    }
  }
  collect(tasks, 'task', 'dueAt', 'reminderMinutes', '任务截止提醒')
  collect(tasks, 'task-start', 'startAt', 'startReminderMinutes', '任务开始提醒')
  collect(events, 'event', 'startAt', 'reminderMinutes', '日程提醒')
  return result
}

// Deliver with the macOS user's notification settings. A unique claim prevents replay
// after restarts. Failed OS invocations release the claim for the next tick.
export function startMacNotifications(db, dir) {
  if (
    process.platform !== 'darwin' ||
    process.env.PLANNER_NOTIFICATIONS === 'off'
  )
    return () => {}
  const file = join(dir, 'notification-ledger.sqlite')
  writeFileSync(file, '', { flag: 'a', mode: 0o600 })
  const ledger = new DatabaseSync(file)
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  )
  let scanning = false,
    closed = false
  async function scan() {
    if (scanning || closed) return
    scanning = true
    try {
      const now = Date.now()
      const tasks = db
        .prepare(
          'SELECT id,title,status,startAt,dueAt,reminderMinutes,startReminderMinutes FROM tasks WHERE (dueAt IS NOT NULL AND reminderMinutes IS NOT NULL) OR (startAt IS NOT NULL AND startReminderMinutes IS NOT NULL)',
        )
        .all()
      const events = db
        .prepare(
          'SELECT id,title,startAt,endAt,reminderMinutes FROM events WHERE reminderMinutes IS NOT NULL',
        )
        .all()
      ledger.prepare('DELETE FROM sent WHERE at < ?').run(now - 3 * DAY)
      for (const item of dueNotifications(tasks, events, now)) {
        if (closed) break
        const claim = ledger
          .prepare('INSERT OR IGNORE INTO sent VALUES (?,?)')
          .run(item.key, now)
        if (!claim.changes) continue
        try {
          await run(
            '/usr/bin/osascript',
            ['-e', notification, '--', item.label, item.title],
            { timeout: 8000 },
          )
        } catch {
          ledger.prepare('DELETE FROM sent WHERE key=?').run(item.key)
          throw new Error('macOS 暂时无法投递通知，请检查通知设置')
        }
      }
    } catch (error) {
      console.warn('提醒服务：' + error.message)
    } finally {
      scanning = false
      if (closed) ledger.close()
    }
  }
  const timer = setInterval(scan, notificationPollSeconds * 1000)
  timer.unref()
  void scan()
  return () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    if (!scanning) ledger.close()
  }
}
