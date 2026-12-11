import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

test('截止边界、独立进度、可选 AI 配置状态及开始提醒', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-states-'))
  const credentials = {
    password: randomUUID(),
    token: randomUUID(),
    widgetToken: randomUUID(),
  }
  const server = createApp({ dataDir, credentials })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let browser
  t.after(async () => {
    await browser?.close()
    const ended = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await ended
    await rm(dataDir, { recursive: true, force: true })
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const fixed = Date.parse('2031-03-10T12:00:00Z'),
    day = 86400000
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: 'chrome' },
  )
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
  page.setDefaultTimeout(6000)
  await page.clock.setFixedTime(new Date(fixed))
  const auth = { Authorization: 'Bearer ' + credentials.token }
  await page.request.patch(base + '/api/v1/settings', {
    headers: auth,
    data: { urgentDays: 1, timezone: 'UTC' },
  })
  const cases = [
    ['尚未开始的任务', '未开始', 1, day],
    ['刚好在开始点', '正常', 0, 2 * day],
    ['临期阈值外一毫秒', '正常', -day, day + 1],
    ['刚好到达阈值', '临近截止', -day, day],
    ['恰好截止时', '现在截止', -day, 0],
    ['截止后第一毫秒', '已逾期', -day, -1],
    ['已结束的工作', '已完成', -day, -1, 'completed'],
    ['已取消的工作', '已取消', 1, day, 'cancelled'],
  ]
  for (const [title, , from, to, status] of cases) {
    const r = await page.request.post(base + '/api/v1/tasks', {
      headers: auth,
      data: {
        title,
        startAt: new Date(fixed + from).toISOString(),
        dueAt: new Date(fixed + to).toISOString(),
        status: status || 'todo',
        progress: 40,
      },
    })
    assert.ok(r.ok())
  }
  // Exercise the three outcomes deterministically without an external model.
  await page.route('**/api/v1/language', (route) =>
    route.fulfill({ json: { available: false } }),
  )
  await page.goto(base + '/#deadlines')
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  await page.getByLabel('包含已完成与已取消').check()
  for (const [title, state] of cases) {
    const card = page.locator('.deadline-card').filter({ hasText: title })
    await card.getByText(state, { exact: true }).waitFor()
  }
  const future = page
    .locator('.deadline-card')
    .filter({ hasText: '尚未开始的任务' })
  await future.getByText('时间剩余 100%').waitFor()
  await future.getByText('任务完成 40%').waitFor()
  await future.click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('计划开始提醒').selectOption('30')
  await editor.getByLabel('截止提醒').selectOption('60')
  await editor.getByRole('button', { name: '保存任务' }).click()
  await editor.waitFor({ state: 'hidden' })
  const tasks = await (await page.request.get(base + '/api/v1/tasks')).json()
  assert.equal(
    tasks.find((t) => t.title === '尚未开始的任务').startReminderMinutes,
    30,
  )
  await future.click()
  await editor.getByLabel('截止时间').fill('')
  assert.equal(await editor.getByLabel('截止提醒').isDisabled(), true)
  await editor.getByRole('button', { name: '保存任务' }).click()
  await editor.waitFor({ state: 'hidden' })
  const cleared = (await (await page.request.get(base + '/api/v1/tasks')).json())
    .find(t => t.title === '尚未开始的任务')
  assert.equal(cleared.dueAt, null)
  assert.equal(cleared.reminderMinutes, null)
  assert.equal(cleared.startReminderMinutes, 30)
  await page.goto(base + '/#settings')
  await page.getByRole('status').filter({ hasText: '尚未配置' }).waitFor()
  await page.route('**/api/v1/language', (route) =>
    route.fulfill({ status: 503, json: { error: 'offline' } }),
  )
  await page.getByRole('button', { name: '重新检查配置' }).click()
  await page
    .getByRole('status')
    .filter({ hasText: '暂时无法读取配置状态' })
    .waitFor()
  await page.route('**/api/v1/language', (route) =>
    route.fulfill({ json: { available: true } }),
  )
  await page.getByRole('button', { name: '重新检查配置' }).click()
  await page.getByRole('status').filter({ hasText: '已配置' }).waitFor()
  await page.goto(base + '/#today')
  await page.getByRole('button', { name: 'AI 解析', exact: true }).waitFor()
})
