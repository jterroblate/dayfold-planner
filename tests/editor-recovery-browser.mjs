import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

// All writes and faults use this temporary store, never the user's data directory.
test('保存结果分层、内存草稿、版本比较与读取竞态恢复', async (t) => {
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dataDir = await mkdtemp(join(tmpdir(), 'dayfold-editor-recovery-'))
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  const server = createApp({ dataDir, credentials })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  t.after(async () => {
    await browser.close()
    const closed = once(server, 'close')
    server.close(); server.closeAllConnections(); await closed
    await rm(dataDir, { recursive: true, force: true })
  })
  async function fixture(sub, title = randomUUID()) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
    sub.after(() => context.close())
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    const seed = await page.request.post(base + '/api/v1/tasks', { headers: { Authorization: 'Bearer ' + credentials.token }, data: { title } })
    assert.ok(seed.ok())
    const task = await seed.json()
    await page.goto(base + '/#tasks')
    await page.locator('[type=password]').fill(credentials.password)
    await page.locator('[type=password]').press('Enter')
    await page.locator('.task-list').getByText(title, { exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '编辑任务' })
    await dialog.waitFor()
    return { page, dialog, task, context }
  }
  const row = async (page, id) => (await page.request.get(base + '/api/v1/tasks/' + id)).json()

  await t.test('明确保存后读回失败只重读，不再次写入', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '保存后断读')
    let writes = 0, failRead = true
    page.on('request', (request) => { if (request.method() === 'PATCH' && request.url().endsWith('/tasks/' + task.id)) writes++ })
    await page.route('**/api/v1/workspace', (route) => failRead ? route.fulfill({ status: 503, json: { error: '读取暂不可用' } }) : route.continue())
    await dialog.getByLabel('名称', { exact: true }).fill('已经成功保存')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.getByText('已保存，网页更新待重试。请重新读取，无需再次保存。', { exact: true }).waitFor()
    assert.equal((await row(page, task.id)).title, '已经成功保存')
    assert.equal(await dialog.getByRole('button', { name: '保存任务', exact: true }).isDisabled(), true)
    failRead = false
    await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(writes, 1)
    assert.equal((await row(page, task.id)).version, task.version + 1)
  })

  await t.test('读回旧200不能确认新提交，必须读到已确认版本', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '读回旧快照')
    const old = await (await page.request.get(base + '/api/v1/workspace')).json()
    let stale = true, writes = 0
    page.on('request', (request) => { if (request.method() === 'PATCH' && request.url().endsWith('/tasks/' + task.id)) writes++ })
    await page.route('**/api/v1/workspace', (route) => stale ? route.fulfill({ json: old }) : route.continue())
    await dialog.getByLabel('名称', { exact: true }).fill('服务端已是新版本')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.getByText('已保存，网页更新待重试。请重新读取，无需再次保存。', { exact: true }).waitFor()
    assert.equal((await row(page, task.id)).title, '服务端已是新版本')
    await page.getByText(/读到的工作台内容仍较旧/).waitFor()
    stale = false
    await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(writes, 1)
    await page.locator('.task-list').getByText('服务端已是新版本', { exact: true }).waitFor()
  })

  await t.test('结果未知冻结原内容，重试复用同一请求与幂等键', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '响应中断')
    const attempts = []
    await page.route('**/api/v1/tasks/' + task.id, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      attempts.push({ body: route.request().postData(), key: route.request().headers()['idempotency-key'] })
      if (attempts.length === 1) { await route.fetch(); await route.abort('failed') }
      else if (attempts.length === 2) await route.fulfill({ status: 401, json: { error: '核实时登录已过期' } })
      else await route.continue()
    })
    await dialog.getByLabel('名称', { exact: true }).fill('响应丢失也只保存一次')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.getByText(/保存结果待确认/).waitFor()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).isDisabled(), true)
    await dialog.getByRole('button', { name: '核实并重试保存', exact: true }).click()
    await page.locator('[type=password]').fill(credentials.password)
    await page.locator('[type=password]').press('Enter')
    await dialog.waitFor()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).isDisabled(), true)
    await dialog.getByRole('button', { name: '核实并重试保存', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(attempts.length, 3)
    assert.ok(attempts[0].key)
    assert.deepEqual(attempts[0], attempts[1])
    assert.deepEqual(attempts[0], attempts[2])
    assert.equal((await row(page, task.id)).version, task.version + 1)
  })

  await t.test('明确拒绝后可编辑并以新请求保存，删除成功后读取失败不重复删除', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '明确拒绝与删除')
    const keys = []
    let reject = true, deletes = 0, failRead = false
    await page.route('**/api/v1/tasks/' + task.id, async (route) => {
      if (route.request().method() === 'DELETE') deletes++
      if (route.request().method() === 'PATCH') {
        keys.push(route.request().headers()['idempotency-key'])
        if (reject) { reject = false; return route.fulfill({ status: 400, json: { error: '参数未通过校验' } }) }
      }
      await route.continue()
    })
    await dialog.getByLabel('名称', { exact: true }).fill('第一次被明确拒绝')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.getByText('参数未通过校验', { exact: true }).waitFor()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).isDisabled(), false)
    await dialog.getByLabel('名称', { exact: true }).fill('校验后修改重试')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.notEqual(keys[0], keys[1])
    await page.locator('.task-list').getByText('校验后修改重试', { exact: true }).click()
    await page.route('**/api/v1/workspace', (route) => failRead ? route.fulfill({ status: 503, json: { error: '删除后的读取暂不可用' } }) : route.continue())
    failRead = true
    await dialog.getByRole('button', { name: '删除', exact: true }).click()
    await dialog.getByRole('button', { name: '确认删除', exact: true }).click()
    await dialog.getByText('已保存，网页更新待重试。请重新读取，无需再次保存。', { exact: true }).waitFor()
    failRead = false
    await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(deletes, 1)
    assert.equal((await page.request.get(base + '/api/v1/tasks/' + task.id)).status(), 404)
  })

  await t.test('Escape、关闭与外部点击均可继续编辑原草稿', async (sub) => {
    const { page, dialog } = await fixture(sub, '保留关闭草稿')
    await dialog.getByLabel('名称', { exact: true }).fill('还没有保存的输入')
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).inputValue(), '还没有保存的输入')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
    await page.mouse.click(2, 2)
    await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).inputValue(), '还没有保存的输入')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.getByRole('button', { name: '放弃修改', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  })

  await t.test('401重新登录后原内存草稿仍可保存', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '重新登录保留')
    let rejected = false
    await page.route('**/api/v1/tasks/' + task.id, (route) => {
      if (route.request().method() === 'PATCH' && !rejected) {
        rejected = true
        return route.fulfill({ status: 401, json: { error: '登录已过期' } })
      }
      return route.continue()
    })
    await dialog.getByLabel('名称', { exact: true }).fill('登录后继续处理的草稿')
    await dialog.getByLabel('备注').fill('只留在当前页面内存')
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await page.locator('[type=password]').fill(credentials.password)
    await page.locator('[type=password]').press('Enter')
    await dialog.waitFor()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).inputValue(), '登录后继续处理的草稿')
    assert.equal(await dialog.getByLabel('备注').inputValue(), '只留在当前页面内存')
    assert.deepEqual(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) })), { local: [], session: [] })
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await row(page, task.id)).description, '只留在当前页面内存')
  })

  await t.test('412保留草稿，比较后明确确认才采用新版本', async (sub) => {
    const { page, dialog, task } = await fixture(sub, '另一个入口更新')
    await dialog.getByLabel('名称', { exact: true }).fill('我的本地草稿')
    const external = await page.request.patch(base + '/api/v1/tasks/' + task.id, { data: { description: '另一个入口的新备注' } })
    assert.ok(external.ok())
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.getByText('此记录已由另一入口更新。你的草稿已保留，请读取最新记录并比较。', { exact: true }).waitFor()
    assert.equal(await dialog.getByLabel('名称', { exact: true }).inputValue(), '我的本地草稿')
    assert.equal(await dialog.getByRole('button', { name: '保存任务', exact: true }).isDisabled(), true)
    await dialog.getByRole('button', { name: '读取最新记录并比较', exact: true }).click()
    await dialog.locator('table').getByText('另一个入口的新备注', { exact: true }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: '保存任务', exact: true }).isDisabled(), true)
    await dialog.getByRole('button', { name: '已核对，以最新版本保存我的草稿', exact: true }).click()
    await dialog.getByRole('button', { name: '保存任务', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await row(page, task.id)).title, '我的本地草稿')
  })

  await t.test('旧503晚到不覆盖新200，相邻唤醒事件只触发一轮', async (sub) => {
    const { page, dialog } = await fixture(sub, '请求先后顺序')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    let requests = 0, releaseOld
    const oldHeld = new Promise((resolve) => { releaseOld = resolve })
    let sawOld
    const firstStarted = new Promise((resolve) => { sawOld = resolve })
    await page.route('**/api/v1/workspace', async (route) => {
      requests++
      if (requests === 1) { sawOld(); await oldHeld; await route.fulfill({ status: 503, json: { error: '旧请求503' } }) }
      else await route.continue()
    })
    await page.getByRole('button', { name: '重新读取状态', exact: true }).click()
    await firstStarted
    const newRead = page.waitForResponse((r) => r.url().endsWith('/api/v1/workspace') && r.status() === 200)
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
    await newRead
    releaseOld()
    await page.waitForResponse((r) => r.url().endsWith('/api/v1/workspace') && r.status() === 503)
    await page.waitForFunction(() => document.querySelector('.read-status')?.textContent?.startsWith('网页已更新'))
    assert.equal(requests, 2)
    assert.equal(await page.getByText('旧请求503', { exact: true }).count(), 0)
    assert.equal(await page.getByText('状态未知，需在手机核对', { exact: true }).isVisible(), true)
  })

  await t.test('设置未知结果跨页面保留，隐藏时不进入焦点顺序', async (sub) => {
    const { page, dialog } = await fixture(sub, '设置跨页面恢复')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const attempts = []
    await page.route('**/api/v1/settings', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      attempts.push({ body: route.request().postData(), key: route.request().headers()['idempotency-key'] })
      if (attempts.length === 1) { await route.fetch(); await route.abort('failed') }
      else await route.continue()
    })
    await page.getByLabel('临近截止天数').fill('5')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await page.locator('.prefs').getByText(/保存结果待确认/).waitFor()
    await page.getByRole('button', { name: '今日总览', exact: true }).click()
    assert.equal(await page.locator('.settings-container').isVisible(), false)
    assert.equal(await page.getByRole('button', { name: '核实并重试保存', exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.settings-container') !== null), false)
    await page.getByRole('button', { name: '设置', exact: true }).click()
    assert.equal(await page.getByLabel('临近截止天数').inputValue(), '5')
    assert.equal(await page.getByLabel('临近截止天数').isDisabled(), true)
    await page.getByRole('button', { name: '核实并重试保存', exact: true }).click()
    await page.getByText('设置已保存，网页已更新', { exact: true }).waitFor()
    assert.equal(attempts.length, 2)
    assert.deepEqual(attempts[0], attempts[1])
  })

  await t.test('HTML 502给可恢复中文提示，设置保存后的失败只读重试', async (sub) => {
    const { page, dialog } = await fixture(sub, '设置读回恢复')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    let writes = 0, failRead = true
    page.on('request', (request) => { if (request.method() === 'PATCH' && request.url().endsWith('/settings')) writes++ })
    await page.route('**/api/v1/workspace', (route) => failRead ? route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }) : route.continue())
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await page.getByText('已保存，网页更新待重试。请重新读取。', { exact: true }).waitFor()
    await page.getByText(/工作台暂时无法连接（502）/).waitFor()
    assert.equal(await page.getByText(/Unexpected token|JSON.parse|Bad Gateway/).count(), 0)
    failRead = false
    await page.locator('.prefs').getByRole('button', { name: '重新读取', exact: true }).click()
    await page.getByText('设置已保存，网页已更新', { exact: true }).waitFor()
    assert.equal(writes, 1)
  })
})
