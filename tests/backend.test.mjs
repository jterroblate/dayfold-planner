import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/index.mjs'
import { openStore, secret, hash } from '../server/db.mjs'

process.env.PLANNER_NOTIFICATIONS = 'off'

test('v1 个人库升级保留任务与提醒，第二次打开使用同一版本', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'planner-upgrade-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const old = new DatabaseSync(join(dir, 'planner.sqlite'))
  old.exec(await readFile(new URL('../server/migrations/001-planner.sql', import.meta.url), 'utf8'))
  old.exec("INSERT INTO tasks (id,title,priority,status,progress,sortOrder,createdAt,updatedAt,reminderMinutes) VALUES ('old','已有任务','medium','todo',25,1,'2030-01-01','2030-01-01',60); PRAGMA user_version=1;")
  old.close()
  for (let i = 0; i < 2; i++) {
    const db = openStore(dir)
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3)
      const task = db.prepare("SELECT * FROM tasks WHERE id='old'").get()
      assert.deepEqual([task.progress, task.reminderMinutes, task.startReminderMinutes], [25, 60, null])
    } finally {
      db.close()
    }
  }
})

test('API stores one task across reloads and restarts, handles retries, conflicting schedules and restricted sessions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'planner-backend-'))
  const credentials = {
    password: secret(),
    token: secret(),
    widgetToken: secret(),
  }
  let app, base
  const start = async () => {
    app = createApp({ dataDir: dir, credentials })
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    base = 'http://127.0.0.1:' + app.address().port
  }
  const stop = () => new Promise((resolve) => app.close(resolve))
  t.after(async () => {
    if (app.listening) await stop()
    await rm(dir, { recursive: true, force: true })
  })
  await start()
  const headers = { Authorization: 'Bearer ' + credentials.token }
  const request = async (path, method = 'GET', body, auth = headers) => {
    const result = await fetch(base + '/api/v1' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...auth },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await result.json()
    return { status: result.status, data, headers: result.headers }
  }

  assert.equal((await request('/tasks', 'GET', undefined, {})).status, 401)
  assert.equal(
    (
      await request(
        '/login',
        'POST',
        { password: credentials.password },
        { Origin: 'https://different.invalid' },
      )
    ).status,
    403,
  )
  const login = await request(
    '/login',
    'POST',
    { password: credentials.password },
    {},
  )
  assert.equal(login.status, 200)
  const browser = { Cookie: login.headers.get('Set-Cookie').split(';')[0] }
  assert.deepEqual(
    (await request('/tasks', 'GET', undefined, browser)).data,
    [],
  )

  const task = {
    title: '教材编辑',
    dueAt: '2030-02-02T00:10+08:00',
    estimateMinutes: 90,
    progress: 45,
    reminderMinutes: -1440,
  }
  const tokenHeaders = { ...headers, 'Idempotency-Key': 'creation-1' }
  const [one, retry] = await Promise.all([
    request('/tasks', 'POST', task, tokenHeaders),
    request('/tasks', 'POST', task, tokenHeaders),
  ])
  assert.equal(one.status, 201)
  assert.equal(one.data.id, retry.data.id)
  assert.equal(one.data.dueAt, '2030-02-01T16:10:00.000Z')
  assert.equal(one.data.reminderMinutes, -1440)
  const orphan = await request('/tasks', 'POST', {
    title: '无截止的错误提醒', startAt: '2030-03-01T00:00Z', reminderMinutes: 0,
  })
  assert.equal(orphan.status, 400)
  assert.match(orphan.data.error, /dueAt/)
  assert.equal(
    (await request('/tasks', 'POST', { title: '不同任务' }, tokenHeaders))
      .status,
    409,
  )
  assert.equal(
    (await request('/tasks', 'POST', { ...task, dueAt: '2030-02-30T00:00Z' }))
      .status,
    400,
  )
  assert.equal(
    (await request('/tasks', 'POST', { ...task, dueAt: '2030-02-01T00:00' }))
      .status,
    400,
  )
  assert.equal(
    (await request('/tasks', 'POST', { ...task, estimateMinutes: -1 })).status,
    400,
  )
  assert.equal(
    (
      await request(
        '/tasks?q=' + encodeURIComponent('教材'),
        'GET',
        undefined,
        browser,
      )
    ).data.length,
    1,
  )
  assert.deepEqual((await request('/events')).data, [])

  const event = {
    title: '编辑课程',
    startAt: '2030-02-01T08:30+08:00',
    endAt: '2030-02-01T09:30+08:00',
    taskId: one.data.id,
    reminderMinutes: 15,
  }
  const created = await request('/events', 'POST', event)
  assert.equal(created.status, 201)
  const adjacent = {
    ...event,
    startAt: event.endAt,
    endAt: '2030-02-01T10:30+08:00',
  }
  const batch = await request('/events/batch', 'POST', {
    events: [adjacent, event],
    confirmed: true,
  })
  assert.equal(batch.status, 409)
  assert.equal(batch.data.code, 'TIME_CONFLICT')
  assert.equal(batch.data.details[0].id, created.data.id)
  assert.equal((await request('/events')).data.length, 1)
  assert.equal(
    (await request('/events/batch', 'POST', { events: [adjacent] })).status,
    409,
  )
  assert.equal(
    (
      await request('/events/batch', 'POST', {
        events: [adjacent],
        confirmed: true,
      })
    ).status,
    201,
  )
  assert.equal(
    (
      await request('/conflicts', 'POST', {
        startAt: event.startAt,
        endAt: event.endAt,
        excludeId: created.data.id,
      })
    ).data.length,
    0,
  )

  const finished = await request(
    '/tasks/' + one.data.id,
    'PATCH',
    { status: 'completed' },
    { ...browser, 'If-Match': one.headers.get('ETag') },
  )
  assert.equal(finished.data.progress, 100)
  assert.equal(
    (
      await request(
        '/tasks/' + one.data.id,
        'PATCH',
        { progress: 0 },
        { ...browser, 'If-Match': one.headers.get('ETag') },
      )
    ).status,
    412,
  )
  await stop()
  await start()
  assert.equal(
    (await request('/deadlines', 'GET', undefined, browser)).data[0].status,
    'completed',
  )
  assert.equal(
    (await request('/tasks', 'POST', task, tokenHeaders)).data.id,
    one.data.id,
  )
  assert.equal((await request('/tasks')).data.length, 1)
  assert.equal(
    (await request('/logs')).data.filter(
      (entry) => entry.action === 'tasks.create' && entry.outcome === 'success',
    ).length,
    1,
  )
  const readonly = { Authorization: 'Bearer ' + credentials.widgetToken }
  assert.equal(
    (await request('/tasks', 'GET', undefined, readonly)).status,
    200,
  )
  assert.equal((await request('/logs', 'GET', undefined, readonly)).status, 403)
  assert.equal((await request('/context', 'GET', undefined, readonly)).status, 403)
  assert.equal((await request('/tasks', 'POST', task, readonly)).status, 403)
  const removedDeadline = await request('/tasks/' + one.data.id, 'PATCH', { dueAt: null })
  assert.equal(removedDeadline.status, 200)
  assert.equal(removedDeadline.data.reminderMinutes, null)
  const noDeadline = await request('/tasks/' + one.data.id, 'PATCH', { reminderMinutes: 10 })
  assert.equal(noDeadline.status, 400)
  assert.equal((await request('/tasks/' + one.data.id, 'DELETE')).status, 200)
  assert.ok((await request('/events')).data.every((item) => !item.taskId))

  const store = openStore(dir)
  const ticket = secret()
  store
    .prepare('INSERT INTO tickets VALUES (?,?)')
    .run(hash(ticket), Date.now() + 10000)
  store.close()
  const redeem = () =>
    fetch(base + '/open?ticket=' + ticket, { redirect: 'manual' })
  assert.equal((await redeem()).status, 303)
  assert.equal((await redeem()).status, 401)
  assert.equal(
    (await request('/logout', 'POST', undefined, browser)).status,
    200,
  )
  assert.equal(
    (await request('/session', 'GET', undefined, browser)).data.authenticated,
    false,
  )
})
