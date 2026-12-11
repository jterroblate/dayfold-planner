import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, writeFile, chmod, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startPhoneWeb } from '../phone-web/serve.mjs'
import { readConfig, updateConfig } from '../phone-web/config.mjs'

async function fixture(t, delay, healthDelay = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'dayfold-phone-supervisor-'))
  updateConfig(dir, previous => ({ ...previous, provider: 'ngrok', enabled: false }))
  const executable = join(dir, 'mock-ngrok')
  await writeFile(executable, '#!/usr/bin/env node\n' +
    `setTimeout(()=>console.log(JSON.stringify({url:'https://test.ngrok-free.dev'})),${delay});\n` +
    'setInterval(()=>{},1000);process.on("SIGTERM",()=>process.exit(0));\n', { mode: 0o700 })
  await chmod(executable, 0o700)
  const envKeys = ['PLANNER_NGROK_BIN', 'NGROK_AUTHTOKEN', 'PLANNER_PARENT_PID']
  const old = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
  process.env.PLANNER_NGROK_BIN = executable
  process.env.NGROK_AUTHTOKEN = 'local-unit-test-only'
  delete process.env.PLANNER_PARENT_PID
  const backend = createServer((req, res) => {
    backend.emit('health-probe')
    setTimeout(() => res.end('{"ok":true}'), healthDelay)
  })
  backend.listen(0, '127.0.0.1'); await once(backend, 'listening')
  let handle
  t.after(async () => {
    handle?.stop()
    if (handle?.child.exitCode === null) await once(handle.child, 'exit')
    if (handle?.relay.listening) { const ended = once(handle.relay, 'close'); handle.relay.close(); handle.relay.closeAllConnections(); await ended }
    const ended = once(backend, 'close'); backend.close(); backend.closeAllConnections(); await ended
    for (const key of envKeys) old[key] === undefined ? delete process.env[key] : process.env[key] = old[key]
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, backend, start: async () => handle = await startPhoneWeb({ dataDir: dir, backendPort: backend.address().port, relayPort: 0 }) }
}
async function eventually(check) {
  const end = Date.now() + 4000
  while (Date.now() < end) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('连接状态未按预期改变')
}

test('未授权的resume不启动provider；已就绪连接只保存公开HTTPS地址且关闭检查抓包', async t => {
  const f = await fixture(t, 20)
  assert.equal(await startPhoneWeb({ dataDir: f.dir, resume: true }), undefined)
  const handle = await f.start()
  await eventually(() => readConfig(f.dir).origin === 'https://test.ngrok-free.dev')
  assert.ok(handle.child.spawnargs.includes('--inspect=false'))
  assert.ok(handle.child.spawnargs.includes('--url=https://'))
  const config = await readFile(join(f.dir, 'iphone-web.json'), 'utf8')
  assert.ok(!config.includes('local-unit-test-only'))
  assert.equal(JSON.parse(config).enabled, true)
  const runtime = JSON.parse(await readFile(join(f.dir, 'iphone-web-runtime.json'), 'utf8'))
  assert.equal(runtime.origin, 'https://test.ngrok-free.dev')
  assert.equal(runtime.pid, process.pid)
})

test('在provider连接途中取消，迟到的地址不能重新开启手机网页', async t => {
  const f = await fixture(t, 200)
  const handle = await f.start()
  updateConfig(f.dir, previous => ({ ...previous, enabled: false, origin: null, generation: previous.generation + 1 }))
  await eventually(() => handle.child.exitCode !== null)
  assert.equal(readConfig(f.dir).enabled, false)
  assert.equal(readConfig(f.dir).origin, null)
})

test('健康检查期间取消，旧启动不能在探测结束后再次开启外网入口', async t => {
  const f = await fixture(t, 20, 200)
  const health = once(f.backend, 'health-probe')
  const starting = f.start()
  await health
  updateConfig(f.dir, previous => ({ ...previous, enabled: false, origin: null, generation: (previous.generation || 0) + 1 }))
  assert.equal(await starting, undefined)
  assert.equal(readConfig(f.dir).enabled, false)
  assert.equal(readConfig(f.dir).origin, null)
})
