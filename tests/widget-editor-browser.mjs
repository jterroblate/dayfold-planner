import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

async function fixture(t) {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-widget-editor-'))
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const server = createApp({ dataDir, credentials })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  t.after(async () => {
    await browser.close()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    await rm(dataDir, { recursive: true, force: true })
  })
  return { browser, credentials, base: 'http://127.0.0.1:' + server.address().port }
}

test('小组件日期链接在登录后定位五日看板，复用编辑原记录，导航后不反复重置', async (t) => {
  const { browser, credentials, base } = await fixture(t)
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York' })
  page.setDefaultTimeout(7000)
  await page.clock.setFixedTime(new Date('2030-01-09T15:00:00Z'))
  const auth = { Authorization: 'Bearer ' + credentials.token }
  await page.request.patch(base + '/api/v1/settings', { headers: auth, data: { timezone: 'Asia/Shanghai' } })
  const response = await page.request.post(base + '/api/v1/events', {
    headers: auth,
    data: { title: '手机链接验收', startAt: '2030-02-04T10:00:00+08:00', endAt: '2030-02-04T11:00:00+08:00' },
  })
  assert.ok(response.ok())
  const event = await response.json()
  const apiHeaders = []
  page.on('request', (request) => { if (request.url().includes('/api/v1/')) apiHeaders.push(request.headers()) })
  await page.goto(base + '/?view=today&date=2030-02-04')
  await page.locator('[type=password]').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('date'), '2030-02-04')
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  const board = page.getByRole('region', { name: '多日日程看板' })
  await board.waitFor()
  assert.equal(await page.getByLabel('看板起始日期').inputValue(), '2030-02-04')
  assert.equal(new URL(page.url()).searchParams.has('date'), false)
  await board.locator('[data-event-id="' + event.id + '"]').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('名称', { exact: true }).fill('手机链接已修改')
  await dialog.getByRole('button', { name: '保存日程', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const saved = await (await page.request.get(base + '/api/v1/events')).json()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].id, event.id)
  assert.equal(saved[0].title, '手机链接已修改')
  await page.getByLabel('看板起始日期').fill('2030-02-10')
  const refreshed = page.waitForResponse((res) => res.url() === base + '/api/v1/workspace' && res.request().method() === 'GET')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refreshed
  assert.equal(await page.getByLabel('看板起始日期').inputValue(), '2030-02-10')
  assert.ok(apiHeaders.every((headers) => headers['ngrok-skip-browser-warning'] === undefined))
  await page.goto(base + '/?view=deadlines&date=2030-02-04')
  await page.getByRole('heading', { name: '截止看板', exact: true, level: 1 }).waitFor()
  await page.goto(base + '/?view=today&date=2030-02-30')
  await board.waitFor()
  assert.equal(await page.getByLabel('看板起始日期').inputValue(), '2030-01-09')
})

test('外部HTTPS按60秒刷新，ngrok提示头只发给准确匹配的域名', async (t) => {
  const { browser, base } = await fixture(t)
  for (const [host, skipWarning] of [
    ['phone.ngrok-free.dev', true],
    ['phone.ngrok-free.app', true],
    ['phone.ngrok.dev', true],
    ['phone.ngrok.app', true],
    ['phone.ngrok.io', true],
    ['evilngrok.dev', false],
  ]) {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    await page.clock.install({ time: new Date('2030-01-09T15:00:00Z') })
    const requests = []
    await page.route('https://' + host + '/**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/api/v1/')) {
        requests.push({ path: url.pathname, headers: route.request().headers() })
        const data = {
          '/api/v1/session': { authenticated: true },
          '/api/v1/settings': { timezone: 'Asia/Shanghai', theme: 'system', urgentDays: 3 },
          '/api/v1/tasks': [], '/api/v1/events': [],
          '/api/v1/language': { available: false },
          '/api/v1/workspace': { revision: 0, updatedAt: '2030-01-09T15:00:00Z', tasks: [], events: [], settings: { timezone: 'Asia/Shanghai', theme: 'system', urgentDays: 3 } },
          '/api/v1/sync-status': { revision: 0, export: { enabled: false, state: 'disabled' }, phone: { state: 'unknown' }, homeScreen: { state: 'unknown' } },
        }[url.pathname]
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data ?? {}) })
      } else {
        const headers = { ...route.request().headers() }
        delete headers.origin
        delete headers.host
        const response = await route.fetch({ url: base + url.pathname + url.search, headers })
        await route.fulfill({ response })
      }
    })
    await page.goto('https://' + host + '/?view=today&date=2030-02-04')
    await page.getByRole('region', { name: '多日日程看板' }).waitFor()
    const initial = requests.filter((request) => request.path === '/api/v1/workspace').length
    await page.clock.fastForward(45000)
    assert.equal(requests.filter((request) => request.path === '/api/v1/workspace').length, initial)
    const poll = page.waitForResponse((response) => response.url() === 'https://' + host + '/api/v1/workspace')
    await page.clock.fastForward(15100)
    await poll
    assert.equal(requests.filter((request) => request.path === '/api/v1/workspace').length, initial + 1)
    assert.ok(requests.every(({ headers }) => headers['ngrok-skip-browser-warning'] === (skipWarning ? '1' : undefined)))
    await page.close()
  }
})

test('没有本机导出回执时网页显示未知，并说明另一台Mac需要单独核对', async t => {
  const { browser, credentials, base } = await fixture(t)
  const page = await browser.newPage()
  page.setDefaultTimeout(7000)
  await page.goto(base)
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const panel = page.getByRole('region', { name: '保存与同步状态' })
  await panel.getByText('摘要状态未知', { exact: true }).waitFor()
  assert.equal(await panel.getByText('摘要导出未开启', { exact: true }).count(), 0)
  await panel.getByText('使用其他 Mac 同步时，请在那台 Mac 或 iPhone 核对导出状态。', { exact: true }).waitFor()
  const response = await page.request.get(base + '/api/v1/sync-status')
  assert.equal(response.status(), 200)
  assert.deepEqual((await response.json()).export, { enabled: null, state: 'unknown' })
})
