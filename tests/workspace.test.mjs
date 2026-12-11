import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../server/index.mjs'
import { run, snapshot } from '../apple/scriptable/bridge.mjs'

async function setup(t, failExport = false) {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const root = await mkdtemp(join(tmpdir(), 'dayfold-workspace-'))
  const dataDir = join(root, 'data'), drive = join(root, 'drive')
  await mkdir(drive)
  const keys = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  let fail = failExport
  const app = createApp({ dataDir, credentials: keys,
    widgetSync: (mode, options) => {
      if (fail) throw Error('PRIVATE_ERROR_WITH_SECRET')
      return run(mode, { ...options, dir: drive })
    } })
  await writeFile(join(dataDir, 'credentials.json'), JSON.stringify(keys), { mode: 0o600 })
  app.listen(0, '127.0.0.1'); await once(app, 'listening')
  t.after(async () => { app.closeAllConnections(); await new Promise(resolve => app.close(resolve)); await rm(root, { recursive: true, force: true }) })
  const base = 'http://127.0.0.1:' + app.address().port + '/api/v1'
  const request = async (path, method = 'GET', body, extra = {}) => {
    const res = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + keys.token,
      'Content-Type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, data: await res.json(), revision: res.headers.get('x-workspace-revision') }
  }
  return { root, dataDir, drive, keys, app, request, base, setFailure(value) { fail = value } }
}

async function eventually(fn) {
  for (let i = 0; i < 150; i++) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)) }
  assert.fail('状态未在测试窗口内更新')
}

test('工作台聚合快照鉴权且版本随事务更新，重放和失败不推进', async t => {
  const f = await setup(t)
  assert.equal((await fetch(f.base + '/workspace')).status, 401)
  const first = (await f.request('/workspace')).data
  assert.equal(first.revision, 0)
  assert.deepEqual(first.tasks, [])
  assert.deepEqual(first.events, [])
  const headers = { 'Idempotency-Key': randomUUID() }
  const body = { task: { title: '事务内任务' }, event: { title: '关联时段', startAt: '2030-01-10T09:00:00+08:00', endAt: '2030-01-10T10:00:00+08:00' } }
  const saved = await f.request('/events/with-task', 'POST', body, headers)
  assert.equal(saved.status, 200)
  const current = (await f.request('/workspace')).data
  assert.equal(current.revision, 2)
  assert.equal(saved.revision, '2')
  assert.equal(current.events[0].taskId, current.tasks[0].id)
  assert.ok(Number.isFinite(Date.parse(current.updatedAt)))
  assert.deepEqual((await f.request('/events/with-task', 'POST', body, headers)).data, saved.data)
  assert.equal((await f.request('/workspace')).data.revision, current.revision)
  const failure = await f.request('/events/with-task', 'POST', body)
  assert.equal(failure.status, 409)
  const after = (await f.request('/workspace')).data
  assert.equal(after.revision, current.revision)
  assert.equal(after.tasks.length, 1)
  assert.equal(after.events.length, 1)
  const readonly = await fetch(f.base + '/workspace', { headers: { Authorization: 'Bearer ' + f.keys.widgetToken } })
  assert.equal(readonly.status, 200)
  assert.equal((await readonly.json()).revision, current.revision)
  assert.equal((await fetch(f.base + '/sync-status', { headers: { Authorization: 'Bearer ' + f.keys.widgetToken } })).status, 403)
})

test('导出状态按真实摘要版本读回且手机和主屏永远不被Mac代签', async t => {
  const f = await setup(t)
  await run('enable-week', { dataDir: f.dataDir, dir: f.drive, port: f.app.address().port })
  const initial = (await f.request('/sync-status')).data
  assert.equal(initial.export.state, 'exported')
  assert.equal(initial.export.exportedRevision, 0)
  assert.equal(initial.phone.state, 'unknown')
  assert.equal(initial.homeScreen.state, 'unknown')
  const saved = await f.request('/tasks', 'POST', { title: '版本化摘要', startAt: new Date().toISOString() })
  assert.equal(saved.status, 201)
  const exported = await eventually(async () => {
    const state = (await f.request('/sync-status')).data
    return state.export.state === 'exported' && state.export.exportedRevision === Number(saved.revision) && state
  })
  const feed = JSON.parse(await readFile(join(f.drive, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal(feed.revision, exported.revision)
  assert.equal(feed.at, exported.export.exportedAt)
  assert.ok(!JSON.stringify(feed).includes(f.keys.token))
  await run('disable', { dataDir: f.dataDir, dir: f.drive })
  assert.equal((await f.request('/sync-status')).data.export.state, 'disabled')
})

test('导出失败可查但不否认数据库提交成功，诊断不泄漏原始错误', async t => {
  const f = await setup(t)
  await run('enable-week', { dataDir: f.dataDir, dir: f.drive, port: f.app.address().port })
  f.setFailure(true)
  const saved = await f.request('/tasks', 'POST', { title: '已提交但导出离线' })
  assert.equal(saved.status, 201)
  const failed = await eventually(async () => {
    const state = (await f.request('/sync-status')).data
    return state.export.state === 'error' && state
  })
  assert.equal(failed.export.exportedRevision, 0)
  assert.equal(failed.revision, 1)
  assert.ok(!JSON.stringify(failed).includes('PRIVATE_ERROR'))
  assert.ok((await f.request('/workspace')).data.tasks.some(task => task.id === saved.data.id))
  f.setFailure(false)
  await run('sync', { dataDir: f.dataDir, dir: f.drive, port: f.app.address().port })
  assert.equal((await f.request('/sync-status')).data.export.state, 'exported')
})

test('远程主服务没有本机导出配置时保持未知，不能否认另一台Mac已导出', async t => {
  const f = await setup(t)
  const macState = join(f.root, 'separate-mac-state')
  await mkdir(macState, { mode: 0o700 })
  const saved = await f.request('/tasks', 'POST', { title: 'Synthetic remote task' })
  assert.equal(saved.status, 201)
  const remote = (await f.request('/workspace')).data
  await run('enable-week', { dataDir: macState, dir: f.drive,
    fetchData: async () => ({ ...snapshot(remote.tasks, remote.events, remote.settings, new Date(), 7), revision: remote.revision }) })
  const feed = JSON.parse(await readFile(join(f.drive, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal(feed.revision, remote.revision)
  const status = (await f.request('/sync-status')).data
  assert.deepEqual(status.export, { enabled: null, state: 'unknown' })
  assert.equal((await f.request('/context')).data.sync.export.state, 'unknown')
  await assert.rejects(readFile(join(f.dataDir, 'scriptable-sync.sqlite')), { code: 'ENOENT' })
  assert.equal(status.phone.state, 'unknown')
  assert.equal(status.homeScreen.state, 'unknown')
})
