import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, chmod, symlink, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../server/index.mjs'
import { readDeploymentCredentials, verifyDeployment } from '../scripts/verify-deployment.mjs'

process.env.PLANNER_NOTIFICATIONS = 'off'

test('invalid public origins fail before credentials or database creation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dayfold-origin-')); t.after(() => rm(root, { recursive: true, force: true }))
  for (const [index, publicOrigin] of ['http://planner.example.com', 'https://planner.example.com/p/id', 'https://secret@planner.example.com', 'https://planner.example.com?token=private'].entries()) {
    const dataDir = join(root, String(index))
    assert.throws(() => createApp({ dataDir, publicOrigin }), error => !error.message.includes('secret') && !error.message.includes('private'))
    await assert.rejects(stat(dataDir), { code: 'ENOENT' })
  }
})

test('deployment verification exercises private web and actual MCP without writing schedules or leaking data', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-cloud-verify-'))
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const origin = 'https://planner.example.com'
  const app = createApp({ dataDir, credentials, publicOrigin: origin })
  app.listen(0, '127.0.0.1'); await once(app, 'listening')
  const db = new DatabaseSync(join(dataDir, 'planner.sqlite'), { readOnly: true })
  t.after(async () => {
    db.close(); app.closeAllConnections(); await new Promise(resolve => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  })
  const local = 'http://127.0.0.1:' + app.address().port
  const headers = { Authorization: 'Bearer ' + credentials.token, 'Content-Type': 'application/json' }
  await fetch(local + '/api/v1/tasks', { method: 'POST', headers, body: JSON.stringify({ title: 'Private synthetic marker ' + randomUUID() }) })
  const snapshot = () => ['tasks', 'events', 'logs', 'requests', 'workspace_state', 'sessions'].map(table =>
    db.prepare('SELECT * FROM ' + table).all())
  const before = snapshot()
  const calls = []
  const bridge = async (input, init = {}) => {
    const url = new URL(String(input)); assert.equal(url.origin, origin)
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers); headers.set('Host', url.host)
    calls.push({ path: url.pathname, method: init.method || 'GET' })
    // Simulate an HTTPS ingress preserving Host. Native fetch rewrites Host.
    return new Promise((resolve, reject) => {
      const request = httpRequest(local + url.pathname + url.search, {
        method: init.method || 'GET', headers: Object.fromEntries(headers), signal: init.signal,
      }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
          status: response.statusCode, headers: response.headers,
        })))
      })
      request.on('error', reject)
      request.end(init.body)
    })
  }
  const result = await verifyDeployment({ url: origin, credentials, fetchImpl: bridge })
  assert.equal(result.passed, true, JSON.stringify(result))
  assert.ok(result.checks.some(check => check.name === 'mcp_context_matches_web' && check.passed))
  assert.deepEqual(snapshot(), before)
  const acceptsAnyPassword = async (input, init = {}) => {
    if (new URL(String(input)).pathname === '/api/v1/login')
      init = { ...init, body: JSON.stringify({ password: credentials.password }) }
    return bridge(input, init)
  }
  const openLogin = await verifyDeployment({ url: origin, credentials, fetchImpl: acceptsAnyPassword })
  assert.equal(openLogin.passed, false)
  assert.ok(openLogin.checks.some(check => check.name === 'wrong_password_denied' && !check.passed))
  assert.deepEqual(snapshot(), before, 'even a faulty login session is closed')
  const rejectsButIssuesSession = async (input, init = {}) => {
    const response = await acceptsAnyPassword(input, init)
    if (new URL(String(input)).pathname === '/api/v1/login')
      return new Response(JSON.stringify({ code: 'INVALID_PASSWORD' }), { status: 401, headers: response.headers })
    return response
  }
  const faultyCookie = await verifyDeployment({ url: origin, credentials, fetchImpl: rejectsButIssuesSession })
  assert.equal(faultyCookie.passed, false)
  assert.ok(faultyCookie.checks.some(check => check.name === 'wrong_password_denied' && !check.passed))
  assert.deepEqual(snapshot(), before, 'a session wrongly issued with 401 is also closed')
  const mixedCookieAttributes = async (input, init = {}) => {
    const response = await bridge(input, init)
    if (new URL(String(input)).pathname !== '/api/v1/login') return response
    const headers = new Headers(response.headers)
    const cookies = headers.getSetCookie(); headers.delete('set-cookie')
    for (const cookie of cookies) headers.append('set-cookie', cookie.replace(/;\s*Secure\b/i, ''))
    headers.append('set-cookie', 'proxy_marker=synthetic; Secure; HttpOnly; SameSite=Strict')
    return new Response(await response.arrayBuffer(), { status: response.status, headers })
  }
  const mixed = await verifyDeployment({ url: origin, credentials, fetchImpl: mixedCookieAttributes })
  assert.equal(mixed.passed, false)
  assert.ok(mixed.checks.some(check => check.name === 'secure_session_cookie' && !check.passed))
  assert.deepEqual(snapshot(), before)
  assert.equal(result.businessDataChanged, false)
  for (const secret of Object.values(credentials)) assert.ok(!JSON.stringify(result).includes(secret))
  assert.ok(!JSON.stringify(result).includes('Private synthetic marker'))
  assert.ok(calls.every(call => call.method === 'GET' || ['/mcp', '/api/v1/login', '/api/v1/logout', '/api/v1/capture/resolve'].includes(call.path)))
  const wrong = await verifyDeployment({ url: origin, credentials: { ...credentials, password: randomUUID() }, fetchImpl: bridge })
  assert.equal(wrong.passed, false)
  assert.ok(wrong.checks.some(check => check.name === 'password_login' && !check.passed))
  assert.deepEqual(snapshot(), before)
  const swapped = await verifyDeployment({ url: origin,
    credentials: { ...credentials, token: credentials.widgetToken, widgetToken: credentials.token }, fetchImpl: bridge })
  assert.equal(swapped.passed, false)
  assert.deepEqual(snapshot(), before, 'swapped roles never enter a business write path or add an audit record')
})

test('public or redirected frontends never pass as a private deployment; errors redact remote content', async () => {
  const keys = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const publicSite = await verifyDeployment({ url: 'https://planner.example.com', credentials: keys,
    fetchImpl: async input => new Response(JSON.stringify(String(input).endsWith('/healthz') ? { ok: true } : { authenticated: false }), { status: 200 }) })
  assert.equal(publicSite.passed, false)
  assert.ok(publicSite.checks.some(check => check.name === 'anonymous_denied:/tasks' && !check.passed))
  const broken = await verifyDeployment({ url: 'https://planner.example.com', credentials: keys,
    fetchImpl: async () => { throw Error('sensitive remote detail ' + keys.token) } })
  assert.equal(broken.passed, false)
  assert.ok(!JSON.stringify(broken).includes(keys.token))
})

test('private credential files require safe ownership, permissions and separate roles', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dayfold-cloud-keys-')); t.after(() => rm(dir, { recursive: true, force: true }))
  const keys = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const file = join(dir, 'keys.json')
  await writeFile(file, JSON.stringify(keys), { mode: 0o600 })
  assert.deepEqual(await readDeploymentCredentials(file), keys)
  if (process.platform !== 'win32') {
    await chmod(file, 0o644)
    await assert.rejects(readDeploymentCredentials(file), /安全/)
    await chmod(file, 0o600)
    const linked = join(dir, 'linked.json'); await symlink(file, linked)
    await assert.rejects(readDeploymentCredentials(linked), /安全/)
  }
  await writeFile(file, JSON.stringify({ ...keys, token: keys.password }))
  await assert.rejects(readDeploymentCredentials(file), /安全/)
})
