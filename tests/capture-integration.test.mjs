import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/index.mjs'

process.env.PLANNER_NOTIFICATIONS = 'off'

test('capture HTTP and MCP are authenticated and read-only; normalized facts use ordinary versioned writes', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'planner-capture-'))
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const app = createApp({ dataDir, credentials })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port
  const client = new Client({ name: 'capture-fixture', version: '1' })
  const db = new DatabaseSync(join(dataDir, 'planner.sqlite'), { readOnly: true })
  t.after(async () => {
    await client.close()
    db.close()
    app.closeAllConnections()
    await new Promise(resolve => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  })
  const request = async (path, body, token = credentials.token, method = 'POST') => {
    const response = await fetch(base + '/api/v1' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json(), headers: response.headers }
  }
  await request('/settings', { timezone: 'Asia/Shanghai' }, credentials.token, 'PATCH')
  const snapshot = () => Object.fromEntries(['tasks', 'events', 'logs', 'requests', 'workspace_state'].map(table =>
    [table, db.prepare('SELECT * FROM ' + table).all()]))
  const before = snapshot()
  const facts = {
    intent: 'create_event', source: { messageAt: '2020-01-08' },
    candidates: [{ title: '合成讨论', dateExpressions: ['明天'], startTime: '14:00', durationMinutes: 60, confirmation: 'confirmed' }],
  }
  assert.equal((await request('/capture/resolve', facts, null)).status, 401)
  assert.equal((await request('/capture/resolve', facts, credentials.widgetToken)).status, 403)
  const resolved = await request('/capture/resolve', facts)
  assert.equal(resolved.status, 200)
  assert.equal(resolved.headers.get('Cache-Control'), 'no-store')
  assert.equal(resolved.body.status, 'ready')
  const times = resolved.body.candidates[0].normalized
  assert.equal(Date.parse(times.startAt), Date.parse('2020-01-09T14:00:00+08:00'))
  assert.equal(Date.parse(times.endAt), Date.parse('2020-01-09T15:00:00+08:00'))
  const missing = await request('/capture/resolve', { ...facts, source: {} })
  assert.equal(missing.body.status, 'needs_clarification')
  assert.ok(missing.body.questions.length)
  const noEnd = await request('/capture/resolve', {
    ...facts, candidates: [{ ...facts.candidates[0], durationMinutes: undefined }],
  })
  assert.equal(noEnd.body.status, 'needs_clarification')
  const tentative = await request('/capture/resolve', {
    ...facts, candidates: [{ ...facts.candidates[0], confirmation: 'tentative' }],
  })
  assert.equal(tentative.body.status, 'needs_clarification')
  for (const invalid of [{ ...facts, image: 'data:image/png;base64,fixture' }, { ...facts, intent: 'delete_all' }, { ...facts, receivedAt: '2035-01-01T00:00:00Z' }]) {
    const result = await request('/capture/resolve', invalid)
    assert.equal(result.status, 400)
    assert.equal(result.body.code, 'INVALID_CAPTURE')
    assert.ok(!JSON.stringify(result.body).includes('data:image'))
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: { headers: { Authorization: 'Bearer ' + credentials.token } },
  }))
  const { tools } = await client.listTools()
  assert.equal(tools.length, 24)
  assert.equal(tools.find(tool => tool.name === 'resolve_capture').annotations.readOnlyHint, true)
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  const viaMcp = await call('resolve_capture', facts)
  assert.equal(viaMcp.status, 'ready')
  assert.deepEqual(snapshot(), before, 'capture resolution must not log, mutate or create idempotency entries')
  const write = { title: facts.candidates[0].title, ...times, requestId: randomUUID() }
  const created = await call('create_event', write)
  assert.equal((await call('create_event', write)).id, created.id)
  const changed = await call('update_event', {
    id: created.id, version: created.version,
    changes: { title: '合成讨论已改期', startAt: '2020-01-10T14:00:00+08:00', endAt: '2020-01-10T15:00:00+08:00' },
    requestId: randomUUID(),
  })
  assert.equal(changed.id, created.id)
  const rows = await request('/events?from=2020-01-08T00:00:00Z&to=2020-01-11T00:00:00Z', undefined, credentials.token, 'GET')
  assert.equal(rows.body.length, 1)
  assert.equal(rows.body[0].title, changed.title)
  assert.equal(rows.body[0].id, created.id)
})
