import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/index.mjs'
import { plannerFunctions } from '../mcp/function-tools.mjs'
import { dueNotifications } from '../planning/notify.mjs'

test('two MCP transports and the web API share one task and conflict policy', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dir = await mkdtemp(join(tmpdir(), 'planner-mcp-'))
  const credentials = {
    password: randomUUID(),
    token: randomUUID(),
    widgetToken: randomUUID(),
  }
  const server = createApp({ dataDir: dir, credentials })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const headers = { Authorization: 'Bearer ' + credentials.token }
  const http = new Client({ name: 'test-http', version: '1' })
  const stdio = new Client({ name: 'test-stdio', version: '1' })
  t.after(async () => {
    await Promise.allSettled([http.close(), stdio.close()])
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  assert.equal((await fetch(base + '/mcp', { method: 'POST' })).status, 401)
  await http.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers },
    }),
  )
  await stdio.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../mcp/stdio.mjs', import.meta.url))],
      env: {
        PLANNER_API_URL: base + '/api/v1',
        PLANNER_TOKEN: credentials.token,
      },
    }),
  )
  async function call(client, name, args = {}) {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  const create = {
    title: '课程验收',
    estimateMinutes: 120,
    requestId: randomUUID(),
  }
  const task = await call(http, 'create_task', create)
  assert.equal(task.id, (await call(http, 'create_task', create)).id)
  const different = await http.callTool({
    name: 'create_task',
    arguments: { ...create, title: '不同请求' },
  })
  assert.equal(different.isError, true)
  assert.equal(
    (await call(stdio, 'get_task', { id: task.id })).title,
    create.title,
  )
  assert.equal(
    (await (await fetch(base + '/api/v1/tasks', { headers })).json()).length,
    1,
  )
  await call(stdio, 'update_task', {
    id: task.id,
    changes: { title: '课程第二版' },
    requestId: randomUUID(),
  })
  assert.equal((await call(http, 'list_tasks', { q: '第二版' }))[0].id, task.id)
  const stale = await http.callTool({
    name: 'update_task',
    arguments: {
      id: task.id,
      changes: { title: '过期版本' },
      version: task.version,
      requestId: randomUUID(),
    },
  })
  assert.equal(stale.isError, true)
  assert.equal(JSON.parse(stale.content[0].text).status, 412)
  const event = {
    title: '备课',
    startAt: '2030-11-25T11:00:00+08:00',
    endAt: '2030-11-25T12:00:00+08:00',
    taskId: task.id,
  }
  await call(stdio, 'create_event', { ...event, requestId: randomUUID() })
  assert.equal(
    (
      await call(http, 'check_conflicts', {
        startAt: event.startAt,
        endAt: event.endAt,
      })
    ).length,
    1,
  )
  const conflict = await http.callTool({
    name: 'create_event',
    arguments: { ...event, requestId: randomUUID() },
  })
  assert.equal(conflict.isError, true)
  assert.equal(JSON.parse(conflict.content[0].text).status, 409)
  const linked = {
    task: { title: '新课准备', startAt: '2030-11-26T09:00:00Z', startReminderMinutes: 30 },
    event: { title: '备课时段', startAt: '2030-11-26T09:00:00Z', endAt: '2030-11-26T11:00:00Z' },
    requestId: randomUUID(),
  }
  const pair = await call(stdio, 'create_task_with_event', linked)
  assert.equal(pair.event.taskId, pair.task.id)
  assert.equal(pair.task.startReminderMinutes, 30)
  assert.deepEqual(await call(stdio, 'create_task_with_event', linked), pair)
  const weekdays = await call(stdio, 'preview_schedule', {
    taskId: task.id, from: '2030-11-22T09:00:00+08:00', to: '2030-11-25T18:00:00+08:00',
    timezone: 'Asia/Shanghai', minutes: 120, weekdaysOnly: true, spreadAcrossDays: true,
  })
  assert.deepEqual(weekdays.events.map(event => event.startAt.slice(0, 10)), ['2030-11-22', '2030-11-25'])
  const candidate = await call(http, 'preview_schedule', {
    taskId: task.id,
    from: '2030-11-25T09:00:00+08:00',
    to: '2030-11-25T18:00:00+08:00',
    timezone: 'Asia/Shanghai',
    minutes: 60,
    blockMinutes: 60,
  })
  assert.ok(candidate.events.length > 0)
  const approved = {
    events: candidate.events,
    previewToken: candidate.previewToken,
    confirmed: true,
    requestId: randomUUID(),
  }
  const booked = await call(http, 'apply_schedule', approved)
  assert.equal(booked.length, candidate.events.length)
  assert.deepEqual(await call(http, 'apply_schedule', approved), booked)
  const adapter = await plannerFunctions(stdio)
  assert.ok(
    adapter.tools.some((tool) => tool.function.name === 'complete_task'),
  )
  const completed = await adapter.dispatch({
    id: 'test-call',
    type: 'function',
    function: {
      name: 'complete_task',
      arguments: JSON.stringify({ id: task.id, requestId: randomUUID() }),
    },
  })
  assert.equal(JSON.parse(completed.content).success, true)
  const finished = await call(http, 'get_task', { id: task.id })
  assert.equal(finished.status, 'completed')
  const affected = [{ type: 'task', id: task.id, version: finished.version }]
  const preview = await call(http, 'preview_batch_delete', { items: affected })
  assert.equal(preview.items[0].title, finished.title)
  assert.ok((await call(http, 'get_task', { id: task.id })).id)
  const deleted = await call(http, 'apply_batch_delete', {
    items: affected,
    confirmed: true,
    previewToken: preview.previewToken,
    requestId: randomUUID(),
  })
  assert.equal(deleted.confirmed, true)
  assert.deepEqual((await call(http, 'list_tasks', {})).map(item => item.id), [pair.task.id])

  const context = await call(stdio, 'get_context')
  assert.ok(Number.isFinite(Date.parse(context.now)))
  assert.equal(context.notifications.state, 'disabled')
  assert.equal(context.notifications.enabled, false)
  assert.equal(context.notifications.requiresRunningService, true)
  assert.equal(context.notifications.pollIntervalSeconds, 30)
  assert.equal(context.notifications.systemPermission, 'unverified')
  assert.equal(context.notifications.channel, process.platform === 'darwin' ? 'macos_notification_center' : null)
  assert.ok(adapter.tools.some(tool => tool.function.name === 'create_reminder'))
  const onceAt = { title: '提醒我交材料', at: '2030-04-09T09:00:00+08:00', requestId: randomUUID() }
  const reminder = await call(stdio, 'create_reminder', onceAt)
  assert.equal(reminder.ruleState, 'saved')
  assert.equal(reminder.remindAt, '2030-04-09T01:00:00.000Z')
  assert.equal(reminder.notifications.enabled, false)
  assert.equal(reminder.notifications.deliveryReceiptAvailable, false)
  assert.equal((await call(stdio, 'create_reminder', onceAt)).taskId, reminder.taskId)
  const stored = await call(http, 'get_task', { id: reminder.taskId })
  assert.equal(stored.startReminderMinutes, 0)
  assert.equal(stored.dueAt, null)
  const trigger = Date.parse(reminder.remindAt)
  assert.deepEqual(dueNotifications([stored], [], trigger - 1), [])
  assert.deepEqual(dueNotifications([stored], [], trigger).map(r => r.label), ['任务开始提醒'])
  assert.equal((await call(http, 'list_tasks', { q: onceAt.title })).length, 1)
})
