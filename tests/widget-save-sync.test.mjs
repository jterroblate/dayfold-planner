import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../server/index.mjs'
import { run } from '../apple/scriptable/bridge.mjs'

test('已提交的网页修改自动进入同一份小组件摘要，非法保存不导出，关闭后不恢复', async t => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const root = await mkdtemp(join(tmpdir(), 'dayfold-save-widget-'))
  const dir = join(root, 'drive'), dataDir = join(root, 'data')
  await mkdir(dir)
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  let syncs = 0
  const server = createApp({ dataDir, credentials, widgetSync: async (mode, opts) => {
    syncs++
    return run(mode, { ...opts, dir })
  } })
  await writeFile(join(dataDir, 'credentials.json'), JSON.stringify(credentials), { mode: 0o600 })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => {
    const ended = once(server, 'close'); server.close(); server.closeAllConnections(); await ended
    await rm(root, { recursive: true, force: true })
  })
  const port = server.address().port, base = 'http://127.0.0.1:' + port
  const auth = { Authorization: 'Bearer ' + credentials.token, 'Content-Type': 'application/json' }
  const feed = async () => JSON.parse(await readFile(join(dir, 'dayfold-widget-v1.json'), 'utf8'))
  async function eventually(check) {
    const end = Date.now() + 4000
    while (Date.now() < end) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('已保存的记录未进入小组件摘要')
  }
  await run('enable-week', { dataDir, dir, port })
  const response = await fetch(base + '/api/v1/tasks', { method: 'POST', headers: auth,
    body: JSON.stringify({ title: '手机编辑同步验收', dueAt: new Date(Date.now() + 10 * 86400000).toISOString() }) })
  assert.equal(response.status, 201)
  const saved = await response.json()
  await eventually(async () => (await feed()).deadlines.some(task => task.title === saved.title))
  const changed = await fetch(base + '/api/v1/tasks/' + saved.id, { method: 'PATCH', headers: { ...auth, 'If-Match': '"' + saved.version + '"' },
    body: JSON.stringify({ title: '手机已修改的同一记录', progress: 40 }) })
  assert.equal(changed.status, 200)
  assert.equal((await changed.json()).id, saved.id)
  await eventually(async () => (await feed()).deadlines.some(task => task.title === '手机已修改的同一记录' && task.progress === 40))
  const beforeInvalid = syncs
  const invalid = await fetch(base + '/api/v1/tasks/' + saved.id, { method: 'PATCH', headers: auth, body: JSON.stringify({ progress: 101 }) })
  assert.equal(invalid.status, 400)
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(syncs, beforeInvalid)
  assert.equal((await feed()).deadlines[0].progress, 40)
  await run('disable', { dataDir, dir, port })
  await fetch(base + '/api/v1/tasks/' + saved.id, { method: 'PATCH', headers: auth, body: JSON.stringify({ title: '关闭同步后修改' }) })
  await eventually(async () => syncs > beforeInvalid)
  assert.deepEqual(await readdir(dir), [])
})
