import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

test('相对截止和明确时间、任务与日程原子创建、拖动改期及并发冲突', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-quick-'))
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
  const page = await browser.newPage({
    timezoneId: 'America/New_York',
    viewport: { width: 1440, height: 1000 },
  })
  page.setDefaultTimeout(7000)
  const now = '2030-03-05T15:05:45.127Z'
  await page.clock.setFixedTime(new Date(now))
  await page.request.patch(base + '/api/v1/settings', {
    headers: { Authorization: 'Bearer ' + credentials.token },
    data: { timezone: 'America/New_York' },
  })
  await page.goto(base)
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  const quick = page.getByRole('textbox', { name: '快捷录入' }),
    dialog = page.getByRole('dialog')
  const list = async (path) =>
    (await page.request.get(base + '/api/v1/' + path)).json()
  async function enter(text) {
    await quick.fill(text)
    await quick.press('Enter')
    await dialog.waitFor()
  }
  async function save(action) {
    await dialog.getByRole('button', { name: action, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await enter('从当前时间起十天内完成课程，预计两小时')
  assert.equal(
    await dialog.getByLabel('截止时间').inputValue(),
    '2030-03-15T10:05',
  )
  await dialog.getByText('计划总时长').waitFor()
  await save('保存任务')
  const [first] = await list('tasks')
  assert.equal(first.startAt, now)
  assert.equal(first.dueAt, '2030-03-15T14:05:45.127Z') // Wall clock retained across spring DST.
  assert.equal((await list('events')).length, 0)

  await enter('2030年3月21日18:30前完成课程录制')
  assert.equal(
    await dialog.getByLabel('截止时间').inputValue(),
    '2030-03-21T18:30',
  )
  assert.equal(
    await dialog.getByLabel('名称', { exact: true }).inputValue(),
    '完成课程录制',
  )
  await dialog.getByRole('button', { name: '取消' }).click()

  const scheduled = '下周三下午两点安排两小时整理雅思阅读材料'
  await enter(scheduled)
  assert.equal(await dialog.getByLabel('关联任务').inputValue(), 'new')
  assert.equal(
    await dialog.getByLabel('开始时间').inputValue(),
    '2030-03-13T14:00',
  )
  assert.equal(
    await dialog.getByLabel('结束时间').inputValue(),
    '2030-03-13T16:00',
  )
  await save('保存任务与日程')
  const work = (await list('tasks')).find((t) => t.title === '整理雅思阅读材料')
  assert.equal(work.estimateMinutes, 120)
  const [block] = await list('events')
  assert.equal(block.taskId, work.id)
  await enter(scheduled)
  await dialog.getByRole('button', { name: '保存任务与日程' }).click()
  await dialog.getByRole('button', { name: '确认重叠并保存' }).waitFor()
  assert.equal((await list('tasks')).length, 2) // Failing event did not leave an orphan task.
  await dialog.getByRole('button', { name: '取消' }).click()
  await enter('下周三下午五点去理发')
  assert.equal(await dialog.getByLabel('关联任务').inputValue(), '')
  await save('保存日程')
  assert.equal((await list('tasks')).length, 2)

  await page.goto(base + '/#calendar')
  await page.getByTitle('查看 2030-03-13 的日程', { exact: true }).click()
  const source = page
    .locator('.time-event')
    .filter({ hasText: '整理雅思阅读材料' })
  const target = page.getByRole('button', {
    name: '2030-03-13 11点新建日程',
    exact: true,
  })
  await source.dragTo(target, { targetPosition: { x: 30, y: 2 } })
  assert.equal(
    await dialog.getByLabel('开始时间').inputValue(),
    '2030-03-13T11:00',
  )
  assert.equal(
    await dialog.getByLabel('结束时间').inputValue(),
    '2030-03-13T13:00',
  )
  await save('保存日程')
  assert.equal(
    (await list('events')).find((e) => e.id === block.id).startAt,
    '2030-03-13T15:00:00.000Z',
  )
  await source.dragTo(
    page.getByRole('button', { name: '2030-03-13 9点新建日程', exact: true }),
    { targetPosition: { x: 30, y: 2 } },
  )
  assert.equal(
    await dialog.getByLabel('开始时间').inputValue(),
    '2030-03-13T09:00',
  )
  await page.request.patch(base + '/api/v1/events/' + block.id, {
    data: { description: 'Agent 已更新' },
  })
  await dialog.getByRole('button', { name: '保存日程' }).click()
  await dialog.getByText('此记录已由另一入口更新。你的草稿已保留，请读取最新记录并比较。').waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  const actual = (await list('events')).find((e) => e.id === block.id)
  assert.equal(actual.description, 'Agent 已更新')
  assert.equal(actual.startAt, '2030-03-13T15:00:00.000Z')
  await source.dragTo(
    page.getByRole('button', { name: '2030-03-13 16点新建日程', exact: true }),
    { targetPosition: { x: 30, y: 2 } },
  )
  await dialog.getByRole('button', { name: '保存日程' }).click()
  await dialog.getByRole('button', { name: '确认重叠并保存' }).waitFor()
  assert.equal(
    (await list('events')).find((e) => e.id === block.id).startAt,
    actual.startAt,
  )
  await save('确认重叠并保存')
  await page.getByRole('button', { name: '周', exact: true }).click()
  await source.dragTo(
    page.getByRole('button', { name: '2030-03-14 10点新建日程', exact: true }),
    { targetPosition: { x: 30, y: 2 } },
  )
  await save('保存日程')
  const moved = (await list('events')).find((e) => e.id === block.id)
  assert.equal(moved.startAt, '2030-03-14T14:00:00.000Z')
  assert.equal(moved.taskId, work.id)
  assert.equal(moved.description, 'Agent 已更新')

  const idempotent = {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      task: { title: '课程校对' },
      event: {
        title: '课程校对',
        startAt: '2030-04-01T12:00:00Z',
        endAt: '2030-04-01T13:00:00Z',
      },
    },
  }
  const create = () =>
    page.request.post(base + '/api/v1/events/with-task', idempotent)
  const a = await create(),
    b = await create()
  assert.ok(a.ok() && b.ok())
  assert.deepEqual(await a.json(), await b.json())
  assert.equal(
    (await list('tasks')).filter((t) => t.title === '课程校对').length,
    1,
  )
  assert.equal(
    (await list('events')).filter((e) => e.title === '课程校对').length,
    1,
  )
})
