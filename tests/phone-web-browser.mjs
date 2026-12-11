import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'
import { secret } from '../server/db.mjs'
import { createWebRelay } from '../phone-web/relay.mjs'
import { run } from '../apple/scriptable/bridge.mjs'

const origin = 'https://phone.ngrok-free.dev'

async function eventually(check, description) {
  const until = Date.now() + 5000
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail(description)
}

function throughRelay(server, path, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port: server.address().port,
      path, method, headers, timeout: 5000,
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(Error('临时网页入口超时')))
    req.end(body)
  })
}

test('移动网页通过真实relay登录编辑同一日程，保存后自动更新七日摘要与截止入口', async t => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const oldWidgetToken = process.env.PLANNER_WIDGET_TOKEN
  delete process.env.PLANNER_WIDGET_TOKEN
  const root = await mkdtemp(join(tmpdir(), 'dayfold-phone-web-browser-'))
  const dataDir = join(root, 'data'), drive = join(root, 'mock-scriptable-drive')
  let app, relay, browser
  t.after(async () => {
    await browser?.close()
    for (const server of [relay, app]) {
      if (!server?.listening) continue
      await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
    }
    await rm(root, { recursive: true, force: true })
    if (oldWidgetToken === undefined) delete process.env.PLANNER_WIDGET_TOKEN
    else process.env.PLANNER_WIDGET_TOKEN = oldWidgetToken
  })
  await mkdir(dataDir)
  await mkdir(drive)
  const credentials = { password: secret(), token: secret(), widgetToken: secret() }
  await writeFile(join(dataDir, 'credentials.json'), JSON.stringify(credentials), { mode: 0o600 })
  await writeFile(join(dataDir, 'iphone-web.json'), JSON.stringify({ enabled: true, origin }), { mode: 0o600 })
  const automaticExports = []
  app = createApp({
    dataDir, credentials, publicOrigin: null,
    widgetSync: async (mode, opts) => {
      const result = await run(mode, { ...opts, dir: drive })
      automaticExports.push(result)
      return result
    },
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const backend = 'http://127.0.0.1:' + app.address().port
  relay = createWebRelay({ origin, backend })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const agentHeaders = { Authorization: 'Bearer ' + credentials.token, 'Content-Type': 'application/json' }
  async function agent(path, method = 'GET', body) {
    const response = await fetch(backend + '/api/v1/' + path, {
      method, headers: agentHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    assert.ok(response.ok, '临时本机API请求失败：' + response.status)
    return response.json()
  }
  await agent('settings', 'PATCH', { timezone: 'Asia/Shanghai' })
  const now = new Date()
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now)
  const day = new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)
  const event = await agent('events', 'POST', {
    title: '手机端课程验收', startAt: day + 'T10:00:00+08:00', endAt: day + 'T11:00:00+08:00',
  })
  const deadline = await agent('tasks', 'POST', { title: '手机端截止验收', dueAt: day + 'T23:00:00+08:00', progress: 15 })
  const enabled = await run('enable-week', { dataDir, dir: drive, port: app.address().port })
  assert.equal(enabled.rangeDays, 7)
  assert.equal(enabled.pending, false)
  const readFeed = async () => JSON.parse(await readFile(join(drive, 'dayfold-widget-v1.json'), 'utf8'))
  await eventually(() => automaticExports.length > 0, '首次本机写入应触发自动摘要导出')
  const initialFeed = await readFeed()
  assert.equal(initialFeed.editorURL, origin)
  assert.equal(initialFeed.days.length, 7)

  browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  await page.clock.setFixedTime(now)
  const pageErrors = [], forwarded = [], setCookies = [], routeErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  // Intercept every browser request: even an unexpected hostname cannot leave this test.
  await context.route('**/*', async route => {
    try {
      const incoming = route.request(), url = new URL(incoming.url())
      assert.equal(url.origin, origin, '浏览器不得访问测试入口以外的地址')
      const body = incoming.postDataBuffer()
      const headers = { ...await incoming.allHeaders(), host: url.host, 'x-forwarded-proto': 'https' }
      delete headers['content-length']
      delete headers['transfer-encoding']
      delete headers.connection
      if (body) headers['content-length'] = String(body.length)
      assert.equal(headers.authorization, undefined, '手机请求必须只使用浏览器登录会话')
      forwarded.push({ method: incoming.method(), path: url.pathname, cookie: !!headers.cookie, origin: headers.origin })
      const result = await throughRelay(relay, url.pathname + url.search, incoming.method(), headers, body)
      if (result.headers['set-cookie']) setCookies.push(...result.headers['set-cookie'])
      const responseHeaders = {}
      for (const [name, value] of Object.entries(result.headers))
        if (value !== undefined && !['connection', 'transfer-encoding', 'content-length', 'keep-alive'].includes(name))
          responseHeaders[name] = Array.isArray(value) ? value.join('\n') : String(value)
      await route.fulfill({ status: result.status, headers: responseHeaders, body: result.body })
    } catch (error) {
      routeErrors.push(error.message)
      await route.abort()
    }
  })
  const widgetURL = initialFeed.editorURL + '/?view=today&date=' + day
  await page.goto(widgetURL)
  await page.locator('[type=password]').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('date'), day)
  await page.locator('[type=password]').fill(credentials.password)
  await page.locator('[type=password]').press('Enter')
  const board = page.getByRole('region', { name: '多日日程看板' })
  await board.waitFor()
  assert.equal(await page.getByLabel('看板起始日期').inputValue(), day)
  const cookies = await context.cookies(origin)
  const session = cookies.find(cookie => cookie.name === 'planner_session')
  assert.ok(session)
  assert.equal(session.secure, true)
  assert.equal(session.httpOnly, true)
  assert.equal(session.sameSite, 'Strict')
  assert.equal(session.domain, new URL(origin).hostname)
  assert.equal((await page.evaluate(() => document.cookie)).includes('planner_session'), false)
  assert.ok(setCookies.some(value => value.includes('Secure') && value.includes('HttpOnly') && value.includes('SameSite=Strict')))

  await board.locator('[data-event-id="' + event.id + '"]').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('名称', { exact: true }).fill('手机端课程已改期')
  await dialog.getByLabel('开始时间', { exact: true }).fill(day + 'T14:30')
  await dialog.getByLabel('结束时间', { exact: true }).fill(day + 'T15:30')
  const beforeSave = automaticExports.length
  await dialog.getByRole('button', { name: '保存日程', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await board.locator('[data-event-id="' + event.id + '"]').filter({ hasText: '14:30–15:30' }).waitFor()
  const events = await agent('events')
  assert.equal(events.length, 1)
  assert.equal(events[0].id, event.id)
  assert.equal(events[0].title, '手机端课程已改期')
  assert.equal(events[0].startAt, new Date(day + 'T14:30:00+08:00').toISOString())
  assert.equal(events[0].endAt, new Date(day + 'T15:30:00+08:00').toISOString())
  // No manual sync after the browser save: the committed mutation must publish it.
  const updatedFeed = await eventually(async () => {
    const feed = await readFeed()
    const changed = feed.days.find(group => group.day === day)?.events.find(item => item.title === '手机端课程已改期')
    return changed?.startAt === events[0].startAt && changed.endAt === events[0].endAt ? feed : false
  }, '保存后应自动更新临时七日摘要')
  assert.ok(automaticExports.length > beforeSave)
  assert.equal(updatedFeed.editorURL, origin)
  assert.equal(updatedFeed.deadlines.length, 1)
  for (const value of Object.values(credentials)) assert.ok(!JSON.stringify(updatedFeed).includes(value))
  if (process.env.PHONE_WEB_PREVIEW)
    await page.screenshot({ path: process.env.PHONE_WEB_PREVIEW, fullPage: true })
  await page.goto(updatedFeed.editorURL + '/?view=deadlines&date=' + day)
  await page.getByRole('heading', { name: '截止看板', exact: true, level: 1 }).waitFor()
  await page.getByText('手机端截止验收', { exact: true }).waitFor()
  const tasks = await agent('tasks')
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].id, deadline.id)
  assert.equal(tasks[0].progress, 15)
  assert.ok(forwarded.some(item => item.path === '/api/v1/login' && item.method === 'POST' && item.origin === origin))
  assert.ok(forwarded.some(item => item.path === '/api/v1/events/' + event.id && item.method === 'PATCH' && item.cookie && item.origin === origin))
  assert.ok(forwarded.some(item => item.path.startsWith('/assets/')))
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(routeErrors, [])
})
