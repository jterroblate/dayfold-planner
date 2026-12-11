import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sshSettings } from '../phone-web/serve.mjs'
import { configure } from '../phone-web/configure.mjs'
import { readConfig } from '../phone-web/config.mjs'
import { widgetApiBase, run, snapshot } from '../apple/scriptable/bridge.mjs'
import { readFile } from 'node:fs/promises'

test('SSH belongs to the installer: custom server/ports are valid, preview writes nothing, apply remains disabled', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dayfold-portable-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const key = join(dir, 'private key'), hosts = join(dir, 'known hosts'), data = join(dir, 'state')
  await writeFile(key, 'synthetic private key test only', { mode: 0o600 })
  await writeFile(hosts, 'synthetic pinned host test only', { mode: 0o600 })
  const args = ['--origin', 'https://my-planner.example.org', '--host', 'ssh.example.net', '--user', 'my_planner',
    '--port', '2222', '--remote-port', '45123', '--identity', key, '--known-hosts', hosts]
  assert.equal(configure(args, data).applied, false)
  await assert.rejects(access(data))
  assert.equal(configure([...args, '--apply'], data).applied, true)
  const value = readConfig(data)
  assert.equal(value.enabled, false)
  assert.equal(value.ssh.origin, 'https://my-planner.example.org')
  assert.equal(sshSettings({ ...value, origin: null }).origin, value.ssh.origin, 'origin survives a disconnected/reconnecting relay')
  for (const patch of [{ host: '-oProxyCommand=bad' }, { user: 'name@host' }, { port: 0 }, { remotePort: 65536 }, { origin: 'http://planner.example.org' }])
    assert.throws(() => sshSettings({ ...value, ssh: { ...value.ssh, ...patch } }))
})

test('remote widget API is explicitly HTTPS and credentials cannot be placed in URL or redirected path', () => {
  assert.equal(widgetApiBase(undefined, 4173), 'http://127.0.0.1:4173/api/v1')
  assert.equal(widgetApiBase('https://planner.example.org/api/v1/'), 'https://planner.example.org/api/v1')
  for (const url of ['http://planner.example.org/api/v1', 'https://user:secret@planner.example.org/api/v1',
    'https://planner.example.org/api/v1?token=secret', 'https://planner.example.org/api/v1#fragment',
    'https://planner.example.org/admin/../api/v1', 'https://planner.example.org/'])
    assert.throws(() => widgetApiBase(url))
})

test('direct HTTPS origin provides widget editing without a tunnel; private tokens never enter the exported summary', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dayfold-direct-widget-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dataDir = join(dir, 'data'), drive = join(dir, 'drive')
  await mkdir(dataDir); await mkdir(drive)
  const old = process.env.PLANNER_PUBLIC_ORIGIN
  t.after(() => { if (old === undefined) delete process.env.PLANNER_PUBLIC_ORIGIN; else process.env.PLANNER_PUBLIC_ORIGIN = old })
  const opts = { dataDir, dir: drive, fetchData: async () => snapshot([], [], { timezone: 'Asia/Shanghai' }, new Date('2037-12-10T02:00:00Z'), 7) }
  process.env.PLANNER_PUBLIC_ORIGIN = 'https://planner.example.org'
  await run('enable-week', opts)
  const read = async () => JSON.parse(await readFile(join(drive, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal((await read()).editorURL, 'https://planner.example.org')
  for (const origin of ['http://planner.example.org', 'https://user:private@planner.example.org', 'https://planner.example.org/?token=private']) {
    process.env.PLANNER_PUBLIC_ORIGIN = origin
    await run('sync', opts)
    const feed = await read()
    assert.equal(feed.editorURL, undefined)
    assert.ok(!JSON.stringify(feed).includes('private'))
  }
})

test('Mac exporter reads the explicitly configured central HTTPS service with only its widget token and no redirects', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dayfold-remote-widget-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dataDir = join(dir, 'data'), drive = join(dir, 'drive')
  await mkdir(dataDir); await mkdir(drive)
  const names = ['PLANNER_WIDGET_API_URL', 'PLANNER_WIDGET_TOKEN', 'PLANNER_PUBLIC_ORIGIN']
  const old = Object.fromEntries(names.map(name => [name, process.env[name]]))
  t.after(() => { for (const name of names) { if (old[name] === undefined) delete process.env[name]; else process.env[name] = old[name] } })
  process.env.PLANNER_WIDGET_API_URL = 'https://planner.example.org/api/v1'
  process.env.PLANNER_PUBLIC_ORIGIN = 'https://planner.example.org'
  process.env.PLANNER_WIDGET_TOKEN = 'synthetic-read-only-test-token'
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url)
    assert.equal(url, 'https://planner.example.org/api/v1/workspace')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer synthetic-read-only-test-token')
    return { ok: true, status: 200, json: async () => ({ tasks: [], events: [], settings: { timezone: 'Asia/Shanghai' }, revision: 42, updatedAt: '2037-12-10T02:00:00Z' }) }
  })
  await run('enable-week', { dataDir, dir: drive })
  const feed = JSON.parse(await readFile(join(drive, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal(calls.length, 1)
  assert.equal(feed.revision, 42)
  assert.equal(feed.days.length, 7)
  assert.equal(feed.editorURL, 'https://planner.example.org')
  assert.ok(!JSON.stringify(feed).includes(process.env.PLANNER_WIDGET_TOKEN))
  await assert.rejects(access(join(dataDir, 'planner.sqlite')), 'a remote exporter does not create a second schedule database')
})
