import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

test('今日待办按工作台日期筛选；网页能预览四种工作日与分散排程组合', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-options-'))
  const credentials = {
    password: randomUUID(),
    token: randomUUID(),
    widgetToken: randomUUID(),
  }
  const server = createApp({ dataDir, credentials })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  let browser
  t.after(async () => {
    await browser?.close()
    const ended = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await ended
    await rm(dataDir, { recursive: true, force: true })
  })
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: 'chrome' },
  )
  const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(7000)
  const today = new Date().toISOString().slice(0, 10)
  await page.clock.setFixedTime(new Date(today + 'T12:00:00Z'))
  const saturday = new Date(today + 'T09:00:00Z')
  saturday.setUTCDate(saturday.getUTCDate() + (6 - saturday.getUTCDay() || 7))
  const date = (n, hour = 9) => {
    const copy = new Date(saturday)
    copy.setUTCDate(copy.getUTCDate() + n)
    copy.setUTCHours(hour)
    return copy.toISOString()
  }
  const agent = { Authorization: 'Bearer ' + credentials.token }
  const settings = await page.request.patch(base + '/api/v1/settings', {
    headers: agent,
    data: { timezone: 'UTC' },
  })
  assert.ok(settings.ok())
  async function seed(route, data) {
    const res = await page.request.post(base + '/api/v1/' + route, {
      headers: agent,
      data,
    })
    assert.ok(res.ok(), await res.text())
    return res.json()
  }
  const future = await seed('tasks', {
    title: '尚未开始的备课计划',
    status: 'in_progress',
    estimateMinutes: 120,
    startAt: date(0),
    dueAt: date(4, 18),
  })
  await seed('tasks', { title: '收集待整理' })
  await seed('tasks', { title: '当日交稿', dueAt: today + 'T23:59:00Z' })
  await seed('tasks', { title: '持续跟进', status: 'in_progress' })
  const booked = await seed('tasks', {
    title: '提前安排的工作',
    startAt: date(0),
  })
  await seed('events', {
    taskId: booked.id,
    title: '前期准备',
    startAt: today + 'T08:00:00Z',
    endAt: today + 'T09:00:00Z',
  })

  await page.goto(base)
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  const todos = page.locator('.agenda-day[data-day="' + today + '"]')
  for (const title of ['当日交稿', '前期准备']) {
    await todos.getByText(title, { exact: true }).waitFor()
  }
  await page
    .getByRole('region', { name: '今日待跟进' })
    .getByText('持续跟进', { exact: true })
    .waitFor()
  for (const title of ['尚未开始的备课计划', '收集待整理', '提前安排的工作']) {
    assert.equal(await todos.getByText(title, { exact: true }).count(), 0)
  }
  await todos.getByTitle('新建 ' + today + ' 任务').click()
  const dialog = page.getByRole('dialog')
  assert.equal(
    await dialog.getByLabel('计划开始', { exact: true }).inputValue(),
    today + 'T12:00',
  )
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.goto(base + '/#calendar')
  const trigger = page.getByRole('button', { name: '安排空档' })
  await trigger.click()
  await dialog
    .getByRole('combobox', { name: '任务', exact: true })
    .selectOption(future.id)
  const weekdays = dialog.getByRole('checkbox', { name: /仅工作日/ })
  const spread = dialog.getByRole('checkbox', { name: '分散到多天' })
  assert.equal(await weekdays.isChecked(), false)
  assert.equal(await spread.isChecked(), false)
  async function preview(expected) {
    assert.equal(
      await dialog.getByRole('button', { name: '确认写入日历' }).count(),
      0,
    )
    const response = page.waitForResponse((r) =>
      r.url().endsWith('/api/v1/schedule/preview'),
    )
    await dialog.getByRole('button', { name: '预览可用时间' }).click()
    const result = await response
    assert.ok(result.ok(), await result.text())
    const { events } = await result.json()
    assert.deepEqual(
      events.map((e) => e.startAt),
      expected,
    )
    await dialog.getByText('2 段，共 120 分钟').waitFor()
  }
  await preview([date(0), date(0, 10)]) // Saturday morning, adjacent blocks.
  await weekdays.check()
  await preview([date(2), date(2, 10)]) // Monday morning, adjacent blocks.
  await spread.check()
  await preview([date(2), date(3)]) // Monday and Tuesday.
  await weekdays.uncheck()
  await preview([date(0), date(1)]) // Saturday and Sunday.
  async function assigned() {
    const events = await (
      await page.request.get(base + '/api/v1/events')
    ).json()
    return events
      .filter((e) => e.taskId === future.id)
      .map((e) => e.startAt)
      .sort()
  }
  assert.deepEqual(await assigned(), [])
  await dialog.getByRole('button', { name: '确认写入日历' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await assigned(), [date(0), date(1)])
  await trigger.click()
  assert.equal(await weekdays.isChecked(), false)
  assert.equal(await spread.isChecked(), false)
})
