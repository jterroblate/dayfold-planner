import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudEnvironment } from '../scripts/start-cloud.mjs'
import { normalizePublicOrigin } from '../deployment/origin.mjs'

test('cloud origin accepts a platform HTTPS root and rejects ambiguous or secret-bearing URLs safely', () => {
  assert.equal(normalizePublicOrigin(' https://planner.example.com/ '), 'https://planner.example.com')
  assert.equal(normalizePublicOrigin('https://localhost:8443'), 'https://localhost:8443')
  for (const url of ['http://planner.example.com', 'https://planner.example.com/p/demo',
    'https://planner.example.com/x/..', 'https://planner.example.com/?key=private-fixture',
    'https://user:private-fixture@planner.example.com', 'https://planner.example.com/#private-fixture',
    'https://planner.example.com\\private-fixture', 'https://planner.example.com?', undefined]) {
    assert.throws(() => normalizePublicOrigin(url), error =>
      error.message.includes('HTTPS') && !error.message.includes('private-fixture'))
  }
})

test('cloud configuration requires an explicit whole-disk root and retains caller secrets without printing or replacing them', () => {
  const env = cloudEnvironment({
    RENDER_EXTERNAL_URL: 'https://planner.example.com', PLANNER_PERSISTENT_ROOT: '/var/data/dayfold',
    PORT: '10000', PLANNER_TIMEZONE: 'Asia/Shanghai', PLANNER_PARENT_PID: '12345',
    PLANNER_TOKEN: 'synthetic-token-fixture',
  })
  assert.equal(env.PLANNER_PUBLIC_ORIGIN, 'https://planner.example.com')
  assert.equal(env.PLANNER_DATA_DIR, '/var/data/dayfold/data')
  assert.equal(env.HOST, '0.0.0.0')
  assert.equal(env.PORT, '10000')
  assert.equal(env.TZ, 'Asia/Shanghai')
  assert.equal(env.PLANNER_NOTIFICATIONS, 'off')
  assert.equal(env.PLANNER_TOKEN, 'synthetic-token-fixture')
  assert.equal(env.PLANNER_PARENT_PID, undefined)
  assert.equal(env.PLANNER_PASSWORD, undefined)
  assert.equal(cloudEnvironment({ ...env, PLANNER_PUBLIC_ORIGIN: 'https://custom.example.com' }).PLANNER_PUBLIC_ORIGIN,
    'https://custom.example.com')
  for (const values of [
    { PLANNER_PERSISTENT_ROOT: undefined }, { PLANNER_PERSISTENT_ROOT: 'data' },
    { PLANNER_PERSISTENT_ROOT: '/' }, { PLANNER_DATA_DIR: '/different/data' },
    { PORT: '0' }, { PORT: '100000' }, { PORT: 'private-fixture' },
    { PLANNER_INSTANCE_COUNT: '2' }, { PLANNER_TIMEZONE: '+08:00' },
    { PLANNER_TIMEZONE: 'private-fixture' },
  ]) assert.throws(() => cloudEnvironment({ ...env, ...values }), error => !error.message.includes('private-fixture'))
})

test('cloud wrapper forwards SIGTERM and a same-root restart preserves credentials, records and saved timezone', { timeout: 15000 }, async t => {
  const persistentRoot = await mkdtemp(join(tmpdir(), 'planner-cloud-'))
  const reserve = createServer()
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const port = reserve.address().port
  await new Promise(resolve => reserve.close(resolve))
  const entry = fileURLToPath(new URL('../scripts/start-cloud.mjs', import.meta.url))
  const children = []
  t.after(async () => {
    for (const { child, exited } of children) {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
        await exited
      }
    }
    await rm(persistentRoot, { recursive: true, force: true })
  })
  const boot = async timezone => {
    const child = spawn(process.execPath, [entry], {
      detached: true,
      env: {
        PATH: process.env.PATH,
        PLANNER_PUBLIC_ORIGIN: 'https://planner.example.com', PLANNER_PERSISTENT_ROOT: persistentRoot,
        PLANNER_TIMEZONE: timezone, PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stderr.resume()
    const exited = once(child, 'exit')
    children.push({ child, exited })
    let announcement = ''
    for await (const chunk of child.stdout) {
      announcement += chunk.toString()
      if (announcement.includes('个人日程助手已启动')) break
    }
    assert.ok(announcement.includes('个人日程助手已启动'))
    const base = 'http://127.0.0.1:' + port
    assert.equal((await fetch(base + '/healthz')).status, 200)
    return {
      base,
      async stop() { child.kill('SIGTERM'); assert.equal((await exited)[0], 0) },
    }
  }
  const credentialsFile = join(persistentRoot, 'data', 'credentials.json')
  const first = await boot('Asia/Shanghai')
  const originalCredentials = await readFile(credentialsFile, 'utf8')
  const { token } = JSON.parse(originalCredentials)
  const request = async (base, path, method = 'GET', body) => {
    const response = await fetch(base + '/api/v1' + path, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    assert.ok(response.ok)
    return response.json()
  }
  assert.equal((await request(first.base, '/settings')).timezone, 'Asia/Shanghai')
  const task = await request(first.base, '/tasks', 'POST', { title: '合成云部署重启测试' })
  await request(first.base, '/settings', 'PATCH', { timezone: 'America/New_York' })
  await first.stop()
  const second = await boot('UTC')
  assert.equal(await readFile(credentialsFile, 'utf8'), originalCredentials)
  assert.equal((await request(second.base, '/tasks/' + task.id)).title, task.title)
  assert.equal((await request(second.base, '/settings')).timezone, 'America/New_York')
  await second.stop()
})
