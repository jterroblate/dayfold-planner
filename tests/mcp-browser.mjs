// Run after npm run build: node --test tests/mcp-browser.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/index.mjs'

test('real browser edits a task created through the remote MCP endpoint', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'planner-browser-'))
  const credentials = {
    password: randomUUID(),
    token: randomUUID(),
    widgetToken: randomUUID(),
  }
  const app = createApp({ dataDir, credentials })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port
  const client = new Client({ name: 'web-roundtrip', version: '1' })
  let browser
  t.after(async () => {
    await browser?.close()
    await client.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: {
        headers: { Authorization: 'Bearer ' + credentials.token },
      },
    }),
  )
  const created = await client.callTool({
    name: 'create_task',
    arguments: {
      title: '由 Agent 添加的课程计划',
      requestId: randomUUID(),
    },
  })
  assert.ok(!created.isError)
  const task = JSON.parse(created.content[0].text)

  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: 'chrome' },
  )
  const page = await browser.newPage({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(base)
  await page.locator('input[type="password"]').fill(credentials.password)
  await page.locator('input[type="password"]').press('Enter')
  await page
    .getByRole('button', { name: /全部任务/ })
    .first()
    .click()
  await page.getByText(task.title, { exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '编辑任务' })
  const title = '课程计划 · 已由网页更新'
  await dialog.getByLabel('名称', { exact: true }).fill(title)
  await dialog.getByRole('button', { name: '保存任务' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.reload()
  await page
    .getByRole('button', { name: /全部任务/ })
    .first()
    .click()
  await page.getByText(title, { exact: true }).first().waitFor()
  const readback = await client.callTool({
    name: 'get_task',
    arguments: { id: task.id },
  })
  assert.ok(!readback.isError)
  assert.equal(JSON.parse(readback.content[0].text).title, title)
  assert.deepEqual(errors, [])
})
