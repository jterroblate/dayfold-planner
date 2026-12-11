import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { openStore, secret, transaction } from '../server/db.mjs'
import { service, runMutation } from '../server/service.mjs'
import { createApp } from '../server/index.mjs'

const options = {
  from: '2030-11-25T09:00:00+08:00',
  to: '2030-11-26T18:00:00+08:00',
  timezone: 'Asia/Shanghai', blockMinutes: 60,
}
const minutes = (events) => events.reduce((total, event) => total + (Date.parse(event.endAt) - Date.parse(event.startAt)) / 60_000, 0)

function fixture(t, taskChanges = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'planner-schedule-preview-'))
  const db = openStore(dir)
  let now = Date.parse('2030-11-18T00:00:00Z')
  const api = service(db, secret(), { clock: () => now })
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  function mutate(path, body, { method = 'POST', actor = 'agent:test', key } = {}) {
    return runMutation(db, { method, path, body, actor, key }, () => api.dispatch(method, path, new URLSearchParams(), body, actor))
  }
  const task = mutate('/tasks', {
    title: '课程备课', estimateMinutes: 120, startAt: options.from,
    dueAt: options.to, ...taskChanges,
  })
  function preview(body = {}, actor = 'agent:test') {
    return transaction(db, () => api.previewSchedule({ ...options, taskId: task.id, ...body }, actor))
  }
  const apply = (plan, extra = {}, mutationOptions) => mutate('/schedule/apply', {
    events: plan.events, confirmed: true, previewToken: plan.previewToken, ...extra,
  }, mutationOptions)
  const allEvents = () => api.filterEvents(new URLSearchParams())
  return { db, api, task, mutate, preview, apply, allEvents, advance: (ms) => { now += ms } }
}

const rejects = (callback, code) => assert.throws(callback, (error) => error.status === 409 && error.code === code)

test('排程快照拒绝进度和工时变化，重新预览按新预算计算', async (t) => {
  for (const [changes, remaining] of [[{ progress: 90 }, 12], [{ estimateMinutes: 15 }, 15]]) {
    await t.test(JSON.stringify(changes), (t) => {
      const f = fixture(t)
      const plan = f.preview()
      assert.equal(minutes(plan.events), 120)
      f.mutate('/tasks/' + f.task.id, changes, { method: 'PATCH' })
      rejects(() => f.apply(plan), 'STALE_PREVIEW')
      assert.deepEqual(f.allEvents(), [])
      const fresh = f.preview()
      assert.equal(fresh.requestedMinutes, remaining)
      assert.equal(minutes(fresh.events), remaining)
      assert.equal(minutes(f.apply(fresh)), remaining)
    })
  }
})

test('新增不冲突的关联时段使旧预算失效，任务版本不变也拒绝', (t) => {
  const f = fixture(t)
  const plan = f.preview()
  f.mutate('/events', {
    title: '另一个客户端已安排的工作', taskId: f.task.id,
    startAt: '2030-11-25T14:00:00+08:00', endAt: '2030-11-25T15:00:00+08:00',
  })
  assert.equal(f.api.single('tasks', f.task.id).version, f.task.version)
  rejects(() => f.apply(plan), 'STALE_PREVIEW')
  assert.equal(f.allEvents().length, 1)
  const fresh = f.preview()
  assert.equal(fresh.requestedMinutes, 60)
  assert.equal(minutes(f.apply(fresh)), 60)
})

test('关联时段移出、移入预算窗口或解除关联都会使预览失效', async (t) => {
  for (const action of ['move', 'move-in', 'detach', 'delete']) {
    await t.test(action, (t) => {
      const f = fixture(t)
      const linked = f.mutate('/events', {
        title: '已分配的工作', taskId: f.task.id,
        startAt: action === 'move-in' ? '2030-11-27T14:00:00+08:00' : '2030-11-25T14:00:00+08:00',
        endAt: action === 'move-in' ? '2030-11-27T15:00:00+08:00' : '2030-11-25T15:00:00+08:00',
      })
      const plan = f.preview()
      assert.equal(plan.requestedMinutes, action === 'move-in' ? 120 : 60)
      if (action === 'delete') f.mutate('/events/' + linked.id, {}, { method: 'DELETE' })
      else f.mutate('/events/' + linked.id, action === 'detach' ? { taskId: null } : {
        startAt: action === 'move-in' ? '2030-11-25T14:00:00+08:00' : '2030-11-27T14:00:00+08:00',
        endAt: action === 'move-in' ? '2030-11-25T15:00:00+08:00' : '2030-11-27T15:00:00+08:00',
      }, { method: 'PATCH' })
      rejects(() => f.apply(plan), 'STALE_PREVIEW')
      assert.equal(f.preview().requestedMinutes, action === 'move-in' ? 60 : 120)
    })
  }
})

test('完成、取消、开始时间和截止时间边界仍拒绝旧候选', async (t) => {
  for (const changes of [
    { status: 'completed' }, { status: 'cancelled' },
    { startAt: '2030-11-25T10:30:00+08:00' },
    { dueAt: '2030-11-25T10:30:00+08:00' },
  ]) {
    await t.test(JSON.stringify(changes), (t) => {
      const f = fixture(t)
      const plan = f.preview()
      f.mutate('/tasks/' + f.task.id, changes, { method: 'PATCH' })
      rejects(() => f.apply(plan), 'STALE_PLAN')
      assert.deepEqual(f.allEvents(), [])
    })
  }
})

test('预览后新冲突会撤回整批写入，修复冲突后重新预览可保存', (t) => {
  const f = fixture(t)
  const plan = f.preview()
  const busy = f.mutate('/events', { ...plan.events[1], title: '新预约', taskId: null })
  rejects(() => f.apply(plan), 'TIME_CONFLICT')
  // The first proposed event was inserted before the second conflicted; it must roll back.
  assert.deepEqual(f.allEvents().map((event) => event.id), [busy.id])
  const fresh = f.preview()
  assert.equal(f.apply(fresh).length, 2)
  assert.equal(f.allEvents().length, 3)
})

test('预览凭据必须有效、属于当前客户端且精确对应原始候选', async (t) => {
  for (const change of ['missing', 'tampered', 'otherActor', 'expired', 'changedTitle', 'changedTime', 'changedTask', 'reordered', 'allowConflict']) {
    await t.test(change, (t) => {
      const f = fixture(t)
      const plan = f.preview()
      assert.equal(Date.parse(plan.previewExpiresAt) - Date.parse('2030-11-18T00:00:00Z'), 5 * 60_000)
      const extra = {}
      let mutationOptions
      if (change === 'missing') extra.previewToken = undefined
      if (change === 'tampered') extra.previewToken = plan.previewToken.slice(0, -1) + (plan.previewToken.endsWith('A') ? 'B' : 'A')
      if (change === 'otherActor') mutationOptions = { actor: 'agent:another-client' }
      if (change === 'expired') f.advance(5 * 60_000)
      if (change === 'changedTitle') extra.events = [{ ...plan.events[0], title: '不同内容' }, plan.events[1]]
      if (change === 'changedTime') extra.events = [{ ...plan.events[0], endAt: '2030-11-25T03:00:00.000Z' }, plan.events[1]]
      if (change === 'changedTask') extra.events = [{ ...plan.events[0], taskId: null }, plan.events[1]]
      if (change === 'reordered') extra.events = [...plan.events].reverse()
      if (change === 'allowConflict') extra.events = plan.events.map((event) => ({ ...event, allowConflict: true }))
      rejects(() => f.apply(plan, extra, mutationOptions), 'STALE_PREVIEW')
      assert.deepEqual(f.allEvents(), [])
      const logs = f.db.prepare('SELECT summary FROM logs').all()
      assert.ok(logs.every((row) => !row.summary.includes(plan.previewToken)))
    })
  }
})

test('工作台时区变化需要重预览，其他偏好及无关任务和预约不使预览失效', (t) => {
  const f = fixture(t)
  const stalePlan = f.preview()
  f.mutate('/settings', { timezone: 'America/New_York' }, { method: 'PATCH' })
  rejects(() => f.apply(stalePlan), 'STALE_PREVIEW')
  const fresh = f.preview()
  const other = f.mutate('/tasks', { title: '无关任务' })
  f.mutate('/tasks/' + other.id, { progress: 70, title: '无关任务已更新' }, { method: 'PATCH' })
  f.mutate('/settings', { theme: 'dark' }, { method: 'PATCH' })
  f.mutate('/events', {
    title: '不冲突预约', startAt: '2030-11-25T17:00:00+08:00', endAt: '2030-11-25T18:00:00+08:00',
  })
  // Object property order does not change the exact event values.
  const reorderedKeys = fresh.events.map(({ endAt, title, startAt, taskId }) => ({ endAt, title, startAt, taskId }))
  assert.equal(f.apply(fresh, { events: reorderedKeys }).length, 2)
})

test('真实幂等重试在凭据过期或任务变化后仍返回同一批 ID', (t) => {
  const f = fixture(t)
  const plan = f.preview()
  const saved = f.apply(plan, {}, { key: 'same-user-confirmation' })
  f.advance(10 * 60_000)
  f.mutate('/tasks/' + f.task.id, { status: 'completed' }, { method: 'PATCH' })
  assert.deepEqual(f.apply(plan, {}, { key: 'same-user-confirmation' }), JSON.parse(JSON.stringify(saved)))
  assert.equal(f.allEvents().length, saved.length)
  rejects(() => f.apply(plan), 'STALE_PREVIEW')
})

test('通用事件批量接口保留确认与事务语义，排程接口不能省略凭据', (t) => {
  const f = fixture(t)
  const events = [{ title: '独立预约', startAt: options.from, endAt: '2030-11-25T10:00:00+08:00' }]
  rejects(() => f.mutate('/events/batch', { events }), 'CONFIRMATION_REQUIRED')
  rejects(() => f.mutate('/schedule/apply', { events, confirmed: true }), 'STALE_PREVIEW')
  assert.equal(f.mutate('/events/batch', { events, confirmed: true }).length, 1)
})

test('带签名的服务排程继续按工作台时区跨夏令时安排', (t) => {
  const f = fixture(t, { startAt: null, dueAt: null, estimateMinutes: 180 })
  f.mutate('/settings', { timezone: 'America/New_York' }, { method: 'PATCH' })
  const plan = f.preview({
    from: '2031-03-08T09:00:00-05:00', to: '2031-03-10T18:00:00-04:00',
    timezone: 'America/New_York', spreadAcrossDays: true,
  })
  assert.deepEqual(plan.events.map((event) => event.startAt), [
    '2031-03-08T14:00:00.000Z', '2031-03-09T13:00:00.000Z', '2031-03-10T13:00:00.000Z',
  ])
  assert.equal(minutes(f.apply(plan)), 180)
})

test('HTTP 预览在鉴权后返回签名凭据，写入只接受对应候选', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'planner-schedule-http-'))
  const credentials = { password: secret(), token: secret(), widgetToken: secret() }
  const app = createApp({ dataDir: dir, credentials, notifications: false })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(async () => {
    await new Promise((resolve) => app.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  const request = async (path, body, auth = credentials.token) => {
    const response = await fetch('http://127.0.0.1:' + app.address().port + '/api/v1' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + auth } : {}) },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  assert.equal((await request('/schedule/preview', {}, null)).status, 401)
  const task = await request('/tasks', { title: 'HTTP 排程', estimateMinutes: 120, dueAt: options.to })
  const preview = await request('/schedule/preview', { ...options, taskId: task.body.id })
  assert.equal(preview.status, 200)
  assert.equal(typeof preview.body.previewToken, 'string')
  assert.equal(preview.body.requestedMinutes, 120)
  assert.equal((await request('/schedule/apply', { confirmed: true, events: preview.body.events })).body.code, 'STALE_PREVIEW')
  const saved = await request('/schedule/apply', { confirmed: true, events: preview.body.events, previewToken: preview.body.previewToken })
  assert.equal(saved.status, 201)
  assert.equal(saved.body.length, 2)
})
