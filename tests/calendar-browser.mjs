import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

test('中文录入、预览排程、日历、窄屏导航与主题共享实际数据', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-web-'))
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
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: 'chrome' },
  )
  const page = await browser.newPage({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 1000 },
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(base)
  const password = page.locator('input[type=password]')
  await password.fill(credentials.password)
  await password.press('Enter')
  const quick = page.getByRole('textbox', { name: '快捷录入' })
  await quick.fill('十天内完成课程设计，预计两小时')
  await quick.press('Enter')
  const editor = page.getByRole('dialog')
  assert.equal(await editor.getByLabel('预计工时（分钟）').inputValue(), '120')
  // A fixed future working-day boundary avoids depending on today's remaining
  // office minutes. Keep the semantic two 60-minute blocks assertion below.
  const futureDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
    .format(new Date(Date.now() + 2 * 86400000))
  await editor.getByLabel('计划开始', { exact: true }).fill(futureDay + 'T09:00')
  await editor.getByLabel('所属项目').fill('课程研发')
  await editor.getByRole('button', { name: '保存任务' }).click()
  await editor.waitFor({ state: 'hidden' })
  const get = (path) =>
    page.evaluate(async (p) => (await fetch('/api/v1/' + p)).json(), path)
  assert.equal((await get('events')).length, 0)
  assert.equal((await get('tasks')).length, 1)
  await page.goto(base + '/#calendar')
  await page.getByRole('button', { name: '安排空档' }).click()
  await page.getByRole('button', { name: '预览可用时间' }).click()
  await page.getByText('2 段，共 120 分钟').waitFor()
  assert.equal((await get('events')).length, 0)
  await page.getByRole('button', { name: '确认写入日历' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal((await get('events')).length, 2)
  await page.getByRole('button', { name: '周', exact: true }).click()
  await page.getByRole('button', { name: '日', exact: true }).click()
  await page.goto(base + '/#deadlines')
  await page.getByText('任务完成 0%').waitFor()
  await page.getByRole('button', { name: '列表', exact: true }).click()
  await page.goto(base + '/#settings')
  await page.getByRole('combobox', { name: /外观/ }).selectOption('dark')
  await page.getByRole('button', { name: '保存设置' }).click()
  await page.getByText('设置已保存').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.getByRole('combobox', { name: /外观/ }).selectOption('light')
  await page.getByRole('button', { name: '保存设置' }).click()
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === 'light',
  )
  await page.goto(base + '/#today')
  await quick.waitFor()
  const capture = process.env.PLANNER_SCREENSHOTS
  if (capture) {
    // Only the isolated screenshot workspace receives illustrative tasks.
    const settings = await get('settings')
    const day = new Intl.DateTimeFormat('sv-SE', {
      timeZone: settings.timezone,
    }).format(new Date())
    const due = new Date(Date.now() + 36 * 3600000).toISOString()
    const task = await page.request.post(base + '/api/v1/tasks', {
      data: {
        title: '整理本周雅思写作讲义',
        project: '课程研发',
        priority: 'high',
        status: 'in_progress',
        progress: 60,
        startAt: new Date(Date.now() - 3 * 86400000).toISOString(),
        dueAt: due,
      },
    })
    const { id } = await task.json()
    await page.request.post(base + '/api/v1/tasks', {
      data: {
        title: '校对下周阅读课的练习题',
        priority: 'medium',
        project: '教学教研',
      },
    })
    await page.request.post(base + '/api/v1/tasks', {
      data: { title: '回复课程安排邮件', priority: 'low' },
    })
    await page.request.post(base + '/api/v1/events', {
      data: {
        title: '写作教研讨论',
        startAt: day + 'T10:00:00+08:00',
        endAt: day + 'T11:00:00+08:00',
        taskId: id,
        allowConflict: true,
      },
    })
    await page.request.post(base + '/api/v1/events', {
      data: {
        title: '阅读材料复核',
        startAt: day + 'T14:30:00+08:00',
        endAt: day + 'T15:15:00+08:00',
        allowConflict: true,
      },
    })
    await page.reload()
    await page
      .getByText('整理本周雅思写作讲义', { exact: true })
      .first()
      .waitFor()
    await mkdir(capture, { recursive: true })
    await page.screenshot({
      path: join(capture, 'desktop-example.png'),
      fullPage: true,
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  for (const screen of [
    '今日总览',
    '日历',
    '全部任务',
    '截止看板',
    '项目',
    '设置',
  ]) {
    await page.getByRole('button', { name: '打开导航' }).click()
    await page
      .locator('aside')
      .getByRole('button', { name: screen, exact: true })
      .click()
    await page.waitForFunction(
      (s) => document.querySelector('.crumb b')?.textContent === s,
      screen,
    )
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      '网页溢出：' + screen,
    )
  }
  await page.goto(base + '/#today')
  await quick.waitFor()
  if (capture)
    await page.screenshot({
      path: join(capture, 'mobile-example.png'),
      fullPage: true,
    })
  assert.deepEqual(errors, [])
})
