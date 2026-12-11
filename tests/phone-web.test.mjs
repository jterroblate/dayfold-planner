import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWebRelay } from '../phone-web/relay.mjs'
import { createApp } from '../server/index.mjs'
import { secret } from '../server/db.mjs'

process.env.PLANNER_NOTIFICATIONS = 'off'
const origin = 'https://example.ngrok-free.dev'
const host = new URL(origin).host
async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  return 'http://127.0.0.1:' + server.address().port
}
function send(server, path = '/', { method = 'GET', headers = {}, body, chunked = false } = {}) {
  const payload = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
  const defaults = { Host: host, 'X-Forwarded-Proto': 'https' }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) defaults.Origin = origin
  if (payload) {
    defaults['Content-Type'] = 'application/json'
    if (!chunked) defaults['Content-Length'] = payload.length
  }
  const merged = { ...defaults, ...headers }
  for (const name of Object.keys(merged)) if (merged[name] === null) delete merged[name]
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: merged }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let data
        try { data = JSON.parse(text) } catch { data = text }
        resolve({ status: res.statusCode, headers: res.headers, data })
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    if (chunked && payload) {
      req.write(payload.subarray(0, 128 * 1024))
      req.end(payload.subarray(128 * 1024))
    } else req.end(payload)
  })
}
async function fixture(t, initialOrigin = origin) {
  const root = await mkdtemp(join(tmpdir(), 'planner-phone-web-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>手机日程测试</title>')
  await writeFile(join(dist, 'assets', 'index-test.css'), 'body { color: black }')
  const credentials = { password: secret(), token: secret(), widgetToken: secret() }
  const app = createApp({ dataDir: join(root, 'data'), credentials, distDir: dist, publicOrigin: null })
  const hits = []
  app.prependListener('request', req => hits.push({ method: req.method, path: req.url, headers: req.headers }))
  const backend = await listen(t, app)
  const relay = createWebRelay({ origin: initialOrigin, backend })
  await listen(t, relay)
  return { relay, app, backend, credentials, hits }
}

test('入口配置严格限定 HTTPS 公网 origin 与 HTTP 数字回环后端，未就绪时不触及后端', async t => {
  for (const value of ['http://example.ngrok-free.dev', origin + '/edit', origin + '/edit/..', origin + '?q=x', origin + '?', origin + '#x', 'https://a:b@example.ngrok-free.dev', 'https://localhost', 'https://localhost.', 'https://127.0.0.1', 'https://2130706433', 'https://[::1]', 'https://[::ffff:127.0.0.1]'])
    assert.throws(() => createWebRelay({ origin: value }))
  for (const value of ['https://127.0.0.1', 'http://localhost', 'http://203.0.113.11', 'http://example.invalid', 'http://a:b@127.0.0.1', 'http://127.0.0.1/path'])
    assert.throws(() => createWebRelay({ origin, backend: value }))
  const f = await fixture(t, null)
  assert.equal((await send(f.relay)).status, 503)
  assert.equal(f.hits.length, 0)
  f.relay.setOrigin(origin)
  assert.equal((await send(f.relay)).status, 200)
  assert.throws(() => f.relay.setOrigin(origin + '/bad'))
  assert.equal((await send(f.relay)).status, 200)
  f.relay.setOrigin(null)
  const before = f.hits.length
  assert.equal((await send(f.relay)).status, 503)
  assert.equal(f.hits.length, before)
})

test('手机登录以安全 Cookie 编辑同一条记录，保留版本与幂等约束，退出立即撤销会话', async t => {
  const f = await fixture(t)
  const page = await send(f.relay)
  assert.equal(page.status, 200)
  assert.equal(page.headers['x-content-type-options'], 'nosniff')
  assert.equal(page.headers['x-frame-options'], 'DENY')
  assert.equal(page.headers['strict-transport-security'], 'max-age=86400')
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal((await send(f.relay, '/assets/index-test.css')).status, 200)
  assert.equal((await send(f.relay, '/api/v1/tasks')).status, 401)
  const login = await send(f.relay, '/api/v1/login', { method: 'POST', body: { password: f.credentials.password } })
  assert.equal(login.status, 200)
  const setCookie = login.headers['set-cookie'][0]
  for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(attribute))
  assert.ok(!/Domain=/i.test(setCookie))
  const cookie = setCookie.split(';')[0]
  const auth = { Cookie: 'ignored=secret; ' + cookie, 'X-Forwarded-Host': 'malicious.invalid', 'X-Forwarded-For': '203.0.113.7', 'X-Planner-Client': 'spoofed' }
  const created = await send(f.relay, '/api/v1/tasks', { method: 'POST', headers: { ...auth, 'Idempotency-Key': 'phone-create' }, body: { title: '手机测试事项', progress: 10 } })
  assert.equal(created.status, 201)
  const last = f.hits.at(-1)
  assert.equal(last.headers.host, new URL(f.backend).host)
  assert.equal(last.headers.origin, f.backend)
  assert.equal(last.headers.cookie, cookie)
  for (const key of ['authorization', 'forwarded', 'x-forwarded-host', 'x-forwarded-for', 'x-planner-client', 'transfer-encoding']) assert.equal(last.headers[key], undefined)
  const patch = { method: 'PATCH', headers: { ...auth, 'If-Match': '"' + created.data.version + '"', 'Idempotency-Key': 'phone-edit' }, body: { title: '手机修改原记录', progress: 55 } }
  const changed = await send(f.relay, '/api/v1/tasks/' + created.data.id, patch)
  assert.equal(changed.status, 200)
  assert.equal(changed.data.id, created.data.id)
  assert.equal((await send(f.relay, '/api/v1/tasks/' + created.data.id, patch)).data.version, changed.data.version)
  const direct = await fetch(f.backend + '/api/v1/tasks/' + created.data.id, { headers: { Authorization: 'Bearer ' + f.credentials.token } })
  const reread = await direct.json()
  assert.equal(reread.title, '手机修改原记录')
  assert.equal(reread.progress, 55)
  const stale = await send(f.relay, '/api/v1/tasks/' + created.data.id, { ...patch, headers: { ...auth, 'If-Match': '"' + created.data.version + '"' }, body: { progress: 99 } })
  assert.equal(stale.status, 412)
  const logout = await send(f.relay, '/api/v1/logout', { method: 'POST', headers: auth, body: {} })
  assert.equal(logout.status, 200)
  assert.match(logout.headers['set-cookie'][0], /^planner_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0; Secure$/)
  assert.equal((await send(f.relay, '/api/v1/tasks', { headers: { Cookie: cookie } })).status, 401)
})

test('错误 Host、Origin、写请求缺 Origin、Bearer 和路径混淆全部在上游之前拒绝', async t => {
  const f = await fixture(t)
  const cases = [
    ['/', { headers: { Host: 'malicious.invalid' } }],
    ['/', { headers: { Origin: 'https://malicious.invalid' } }],
    ['/', { headers: { 'X-Forwarded-Proto': 'http' } }],
    ['/', { headers: { 'X-Forwarded-Proto': null } }],
    ['/', { headers: { 'X-Forwarded-Proto': 'http, https' } }],
    ['/api/v1/tasks', { method: 'POST', headers: { Origin: null }, body: { title: '不得写入' } }],
    ['/api/v1/login', { method: 'POST', headers: { Origin: 'null' }, body: { password: f.credentials.password } }],
    ['/api/v1/tasks', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' }, body: { title: '不得写入' } }],
    ['/api/v1/tasks', { headers: { Authorization: 'Bearer ' + f.credentials.token } }],
    ['/api/v1/tasks', { headers: { Authorization: 'Bearer ' + f.credentials.widgetToken } }],
    ['/api/v1/tasks', { headers: { 'Proxy-Authorization': 'Basic example' } }],
    ['/api/v1/tasks', { method: 'OPTIONS' }],
    ['/api/v1/tasks', { method: 'TRACE' }],
    ['/api/v1/tasks', { method: 'PUT', headers: { Origin: null }, body: {} }],
    ['/api/v1/tasks/id', { method: 'PATCH', headers: { Origin: null }, body: {} }],
    ['/api/v1/tasks/id', { method: 'DELETE', headers: { Origin: null } }],
    ['/open?ticket=not-allowed', {}], ['/mcp', {}], ['/healthz', {}],
    ['/%6fpen?ticket=x', {}], ['/assets/../open?ticket=x', {}],
    ['/api/v1/tasks%2f..%2fopen', {}], ['/api/v1//tasks', {}],
    ['//example.ngrok-free.dev/open', {}], ['http://127.0.0.1:4173/open', {}],
    ['/api/v1/tasks\\..\\open', {}], ['/api/v1/tasks/%252e%252e', {}],
    ['/.planner/credentials.json', {}], ['/assets/source.js.map', {}],
    ['/api/v1/tasks', { headers: { Cookie: `planner_session=${'a'.repeat(43)}; planner_session=${'b'.repeat(43)}` } }],
  ]
  for (const [path, options] of cases) {
    const before = f.hits.length
    const result = await send(f.relay, path, options)
    assert.ok([400, 403, 404, 405].includes(result.status), `${options.method ?? 'GET'} ${path}: ${result.status}`)
    assert.equal(f.hits.length, before, '拒绝的请求不能访问上游: ' + path)
  }
  assert.equal(f.hits.length, 0)
})

test('已声明与分块超大内容均返回 413 且不触及上游', async t => {
  const f = await fixture(t)
  for (const chunked of [false, true]) {
    const result = await send(f.relay, '/api/v1/tasks', { method: 'POST', body: Buffer.alloc(256 * 1024 + 1, 97), chunked })
    assert.equal(result.status, 413)
    assert.equal(f.hits.length, 0)
  }
})

test('不跟随后端跳转，仅重建指定会话 Cookie，登录失败全局限流', async t => {
  let hits = 0
  const backend = await listen(t, createServer((req, res) => {
    hits++
    if (req.url === '/api/v1/tasks') {
      res.writeHead(302, { Location: 'http://127.0.0.1/open?ticket=forbidden' })
    } else if (req.url === '/api/v1/settings') {
      res.writeHead(200, { 'Set-Cookie': ['arbitrary=discard; Domain=evil.invalid', `planner_session=${'a'.repeat(43)}; Max-Age=60; Domain=evil.invalid; Path=/bad; SameSite=None`] })
    } else res.writeHead(401)
    res.end('{}')
  }))
  const relay = createWebRelay({ origin, backend })
  await listen(t, relay)
  const redirect = await send(relay, '/api/v1/tasks')
  assert.equal(redirect.status, 502)
  assert.equal(redirect.headers.location, undefined)
  assert.equal(hits, 1)
  const cookies = (await send(relay, '/api/v1/settings')).headers['set-cookie']
  assert.deepEqual(cookies, [`planner_session=${'a'.repeat(43)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=60; Secure`])
  for (let i = 0; i < 12; i++) assert.equal((await send(relay, '/api/v1/login', { method: 'POST', body: { password: 'wrong' } })).status, 401)
  const before = hits
  const limited = await send(relay, '/api/v1/login', { method: 'POST', body: { password: 'wrong' } })
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers['retry-after']) > 0)
  assert.equal(hits, before)
})
