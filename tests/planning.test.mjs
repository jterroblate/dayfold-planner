import test from 'node:test'
import assert from 'node:assert/strict'
import { previewSchedule } from '../planning/schedule.mjs'
import { dueNotifications } from '../planning/notify.mjs'

const task = {
  id: 'abc',
  title: '备课',
  status: 'todo',
  progress: 0,
  estimateMinutes: 150,
  dueAt: '2026-03-09T10:00:00-04:00',
}
const base = {
  timezone: 'America/New_York',
  from: '2026-03-07T18:00:00-05:00',
  to: '2026-03-10T00:00:00-04:00',
  blockMinutes: 60,
}
test('排程按当地工作时间跨 DST，扣除关联日程，避开其他占用', () => {
  const events = [
    {
      taskId: 'abc',
      startAt: '2026-03-08T13:00:00Z',
      endAt: '2026-03-08T13:30:00Z',
    },
    {
      taskId: null,
      startAt: '2026-03-08T14:00:00Z',
      endAt: '2026-03-08T22:00:00Z',
    },
  ]
  const plan = previewSchedule(task, events, base, Date.parse(base.from))
  assert.equal(plan.requestedMinutes, 120)
  assert.equal(plan.remainingMinutes, 30)
  assert.deepEqual(
    plan.events.map((e) => e.startAt),
    ['2026-03-08T13:30:00.000Z', '2026-03-09T13:00:00.000Z'],
  )
  assert.equal(plan.events.at(-1).endAt, '2026-03-09T14:00:00.000Z')
})
test('无有效未来窗口时明确拒绝', () => {
  assert.throws(
    () => previewSchedule(task, [], base, Date.parse(base.to)),
    /截止/,
  )
})
test('只投递有效的到期提醒，任务完成或日程结束后不投递', () => {
  const now = Date.parse('2026-05-01T09:00Z')
  const active = {
    id: 'm',
    title: '交材料',
    dueAt: '2026-05-01T08:00Z',
    reminderMinutes: -60,
    status: 'todo',
  }
  const expired = {
    id: 'e',
    title: '结束',
    startAt: '2026-05-01T07:00Z',
    endAt: '2026-05-01T08:00Z',
    reminderMinutes: 0,
  }
  assert.deepEqual(
    dueNotifications(
      [active, { ...active, status: 'completed' }],
      [expired],
      now,
    ).map((r) => r.label),
    ['任务已逾期'],
  )
  assert.equal(dueNotifications([active], [], now - 1).length, 0)
})

test('独立任务的开始与截止提醒有不同的投递键并尊重任务状态', () => {
  const startAt = '2030-08-01T08:00Z'
  const dueAt = '2030-08-01T09:00Z'
  const reminder = { id: 'only-task', title: '备课', startAt, dueAt, status: 'todo',
    startReminderMinutes: 15, reminderMinutes: 75 }
  const at = Date.parse(startAt) - 15 * 60_000
  assert.deepEqual(dueNotifications([reminder], [], at - 1), [])
  const sent = dueNotifications([reminder], [], at)
  assert.deepEqual(sent.map(x => x.label), ['任务截止提醒', '任务开始提醒'])
  assert.equal(new Set(sent.map(x => x.key)).size, 2)
  for (const status of ['completed', 'cancelled'])
    assert.deepEqual(dueNotifications([{ ...reminder, status }], [], at), [])
})

test('六小时分散到有空的工作日，跨夏令时和周末，保留日期排序', () => {
  const options = {
    from: '2026-03-06T09:00:00-05:00',
    to: '2026-03-11T18:00:00-04:00',
    timezone: 'America/New_York',
    weekdaysOnly: true,
    spreadAcrossDays: true,
    blockMinutes: 60,
  }
  const course = { ...task, estimateMinutes: 360, dueAt: null }
  const occupied = [
    { startAt: '2026-03-09T09:00:00-04:00', endAt: '2026-03-09T18:00:00-04:00' },
    { startAt: '2026-03-10T09:00:00-04:00', endAt: '2026-03-10T10:00:00-04:00' },
  ]
  const plan = previewSchedule(course, occupied, options, Date.parse(options.from))
  assert.equal(plan.remainingMinutes, 0)
  assert.deepEqual(plan.events.map(event => event.startAt), [
    '2026-03-06T14:00:00.000Z', '2026-03-06T15:00:00.000Z',
    '2026-03-10T14:00:00.000Z', '2026-03-10T15:00:00.000Z',
    '2026-03-11T13:00:00.000Z', '2026-03-11T14:00:00.000Z',
  ])
  const weekend = { ...options, from:'2026-03-07T00:00:00-05:00', to:'2026-03-08T23:59:00-04:00' }
  const none = previewSchedule(course, [], weekend, Date.parse(weekend.from))
  assert.equal(none.remainingMinutes, 360)
  assert.deepEqual(none.events, [])
  assert.throws(() => previewSchedule(course, [], {...options, weekdaysOnly:'true'}, Date.parse(options.from)), /布尔/)
})
