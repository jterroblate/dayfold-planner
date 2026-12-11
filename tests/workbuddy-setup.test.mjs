import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, readFile, realpath, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createApp } from '../server/index.mjs'
import { buildConnector, localApiUrl, setupWorkBuddy } from '../mcp/workbuddy/setup.mjs'

process.env.PLANNER_NOTIFICATIONS = 'off'
const root = fileURLToPath(new URL('../', import.meta.url))
const setupScript = fileURLToPath(new URL('../mcp/workbuddy/setup.mjs', import.meta.url))

async function fixture(t, cleanup = true) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'dayfold workbuddy '))
  if (cleanup) t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, configDir: join(dir, 'user config'), dataDir: join(dir, 'private data') }
}

test('安装默认仅预览，生成含空格的绝对路径而不复制令牌或创建文件', async t => {
  const f = await fixture(t)
  const plan = await setupWorkBuddy({ ...f, root })
  assert.equal(plan.applied, false)
  assert.equal(plan.connector.command, process.execPath)
  assert.deepEqual(plan.connector.args, [join(root, 'mcp', 'workbuddy', 'stdio.mjs')])
  assert.equal(plan.connector.env.PLANNER_DATA_DIR, f.dataDir)
  assert.equal(plan.connector.env.PLANNER_CLIENT_NAME, 'WorkBuddy')
  assert.equal(Object.hasOwn(plan.connector.env, 'PLANNER_TOKEN'), false)
  assert.deepEqual(await readdir(f.dir), [])
  const windows = buildConnector({ root: 'D:\\Work Projects\\Dayfold',
    nodePath: 'C:\\Program Files\\nodejs\\node.exe', dataDir: 'E:\\Private Data', platform: 'win32' })
  assert.deepEqual(windows.args, ['D:\\Work Projects\\Dayfold\\mcp\\workbuddy\\stdio.mjs'])
  assert.equal(windows.env.PLANNER_DATA_DIR, 'E:\\Private Data')
  for (const url of ['https://example.com/api/v1', 'file:///api/v1', 'http://user:secret@localhost/api/v1',
    'http://127.0.0.1:4173/api/v1?token=value']) assert.throws(() => localApiUrl(url))
})

test('显式安装保留其他MCP和设置，私有备份、重复执行及同名冲突可控', async t => {
  const f = await fixture(t)
  await mkdir(f.configDir)
  const old = { theme: 'system', mcpServers: { unrelated: { command: 'existing-tool', env: { TOKEN: randomUUID() } } } }
  const original = JSON.stringify(old)
  await writeFile(join(f.configDir, 'mcp.json'), original)
  const applied = await setupWorkBuddy({ ...f, root, apply: true })
  assert.equal(applied.applied, true)
  const current = JSON.parse(await readFile(applied.configFile, 'utf8'))
  assert.deepEqual(current.mcpServers.unrelated, old.mcpServers.unrelated)
  assert.equal(current.theme, 'system')
  assert.deepEqual(current.mcpServers['personal-planner'], applied.connector)
  assert.equal(await readFile(join(applied.backupDirectory, 'mcp.json'), 'utf8'), original)
  if (process.platform !== 'win32') {
    assert.equal((await stat(applied.configFile)).mode & 0o777, 0o600)
    assert.equal((await stat(applied.backupDirectory)).mode & 0o777, 0o700)
  }
  const oldTime = (await stat(applied.configFile)).mtimeMs
  const repeat = await setupWorkBuddy({ ...f, root, apply: true })
  assert.equal(repeat.configChanged, false)
  assert.equal(repeat.skillChanged, false)
  assert.equal((await stat(applied.configFile)).mtimeMs, oldTime)
  await writeFile(applied.skillFile, 'a manually edited skill')
  await assert.rejects(setupWorkBuddy({ ...f, root, apply: true }), /--replace/)
  const replaced = await setupWorkBuddy({ ...f, root, apply: true, replace: true })
  assert.equal(await readFile(join(replaced.backupDirectory, 'SKILL.md'), 'utf8'), 'a manually edited skill')
  assert.deepEqual(JSON.parse(await readFile(applied.configFile)).mcpServers.unrelated, old.mcpServers.unrelated)
})

test('异常JSON、符号链接及同名旧连接器均不会被静默覆盖', async t => {
  const f = await fixture(t)
  await mkdir(f.configDir)
  const config = join(f.configDir, 'mcp.json')
  for (const content of ['invalid JSON', '[]', '{"mcpServers":[]}']) {
    await writeFile(config, content)
    await assert.rejects(setupWorkBuddy({ ...f, root, apply: true }), /JSON|结构无效/)
    assert.equal(await readFile(config, 'utf8'), content)
  }
  const old = { mcpServers: { 'personal-planner': { command: 'a-different-tool' }, other: { command: 'keep' } } }
  await writeFile(config, JSON.stringify(old))
  await assert.rejects(setupWorkBuddy({ ...f, root, apply: true }), /--replace/)
  assert.deepEqual(JSON.parse(await readFile(config)), old)
  const replacement = await setupWorkBuddy({ ...f, root, apply: true, replace: true })
  assert.deepEqual(JSON.parse(await readFile(config)).mcpServers.other, old.mcpServers.other)
  assert.deepEqual(JSON.parse(await readFile(join(replacement.backupDirectory, 'mcp.json'))), old)
  if (process.platform !== 'win32') {
    await rm(config)
    const target = join(f.dir, 'not-a-config.json')
    await writeFile(target, '{}')
    await symlink(target, config)
    await assert.rejects(setupWorkBuddy({ ...f, root, apply: true }), /符号链接/)
    assert.equal(await readFile(target, 'utf8'), '{}')
    await rm(config)
    await rm(join(f.configDir, 'skills'), { recursive: true })
    const other = join(f.dir, 'not-a-skill-directory')
    await mkdir(other)
    await symlink(other, join(f.configDir, 'skills'))
    await assert.rejects(setupWorkBuddy({ ...f, root, apply: true }), /符号链接/)
    assert.deepEqual(await readdir(other), [])
  }
})

async function command(args, env) {
  const child = spawn(process.execPath, [setupScript, ...args], {
    env: { ...process.env, WORKBUDDY_CONFIG_DIR: '', CODEBUDDY_CONFIG_DIR: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', value => { stdout += value })
  child.stderr.on('data', value => { stderr += value })
  const [code] = await once(child, 'exit')
  return { code, stdout, stderr }
}

test('CLI两种配置目录环境不同时优先WorkBuddy，预览不写入其他目录', async t => {
  const f = await fixture(t)
  const codebuddyDir = join(f.dir, 'codebuddy config')
  const env = { WORKBUDDY_CONFIG_DIR: '  ' + f.configDir + '  ', CODEBUDDY_CONFIG_DIR: codebuddyDir }
  const preview = await command([], env)
  assert.equal(preview.code, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).configFile, join(f.configDir, 'mcp.json'))
  assert.deepEqual(await readdir(f.dir), [])
  const applied = await command(['--apply', '--data-dir', f.dataDir], env)
  assert.equal(applied.code, 0, applied.stderr)
  assert.equal(JSON.parse(applied.stdout).configFile, join(f.configDir, 'mcp.json'))
  assert.ok((await stat(join(f.configDir, 'mcp.json'))).isFile())
  await assert.rejects(stat(codebuddyDir), { code: 'ENOENT' })
})

test('CLI首选配置目录仅含空白时回退到去除首尾空白的CodeBuddy目录', async t => {
  const f = await fixture(t)
  const env = { WORKBUDDY_CONFIG_DIR: ' \t\n ', CODEBUDDY_CONFIG_DIR: '  ' + f.configDir + '  ' }
  const preview = await command([], env)
  assert.equal(preview.code, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).configFile, join(f.configDir, 'mcp.json'))
  assert.deepEqual(await readdir(f.dir), [])
  const applied = await command(['--apply', '--data-dir', f.dataDir], env)
  assert.equal(applied.code, 0, applied.stderr)
  assert.ok((await stat(join(f.configDir, 'mcp.json'))).isFile())
})

test('CLI显式配置目录覆盖两个环境变量', async t => {
  const f = await fixture(t)
  const workbuddyDir = join(f.dir, 'workbuddy environment')
  const codebuddyDir = join(f.dir, 'codebuddy environment')
  const env = { WORKBUDDY_CONFIG_DIR: workbuddyDir, CODEBUDDY_CONFIG_DIR: codebuddyDir }
  const preview = await command(['--config-dir', f.configDir], env)
  assert.equal(preview.code, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).configFile, join(f.configDir, 'mcp.json'))
  assert.deepEqual(await readdir(f.dir), [])
  const applied = await command(['--apply', '--config-dir', f.configDir, '--data-dir', f.dataDir], env)
  assert.equal(applied.code, 0, applied.stderr)
  assert.ok((await stat(join(f.configDir, 'mcp.json'))).isFile())
  await assert.rejects(stat(workbuddyDir), { code: 'ENOENT' })
  await assert.rejects(stat(codebuddyDir), { code: 'ENOENT' })
})

test('CLI不回显其他连接器秘密，默认预览与配置目录环境可用', async t => {
  const f = await fixture(t)
  await mkdir(f.configDir)
  const hidden = randomUUID()
  await writeFile(join(f.configDir, 'mcp.json'), JSON.stringify({ mcpServers: { unrelated: { token: hidden } } }))
  const preview = await command([], { CODEBUDDY_CONFIG_DIR: f.configDir })
  assert.equal(preview.code, 0)
  assert.equal(JSON.parse(preview.stdout).applied, false)
  assert.ok(!preview.stdout.includes(hidden) && !preview.stderr.includes(hidden))
  assert.equal(JSON.parse(await readFile(join(f.configDir, 'mcp.json'))).mcpServers['personal-planner'], undefined)
  const applied = await command(['--apply', '--data-dir', f.dataDir], { CODEBUDDY_CONFIG_DIR: f.configDir })
  assert.equal(applied.code, 0)
  assert.ok(!applied.stdout.includes(hidden) && !applied.stderr.includes(hidden))
  const config = JSON.parse(await readFile(join(f.configDir, 'mcp.json')))
  assert.equal(config.mcpServers['personal-planner'].env.PLANNER_DATA_DIR, f.dataDir)
})

test('远程Connector包使用官方传输类型、已声明表单占位符和一致技能副本', async () => {
  const folder = new URL('../mcp/workbuddy/', import.meta.url)
  const metadata = JSON.parse(await readFile(new URL('connector-meta.json', folder)))
  const config = JSON.parse(await readFile(new URL('mcp.json', folder)))
  const schema = JSON.parse(await readFile(new URL('token-schema.json', folder)))
  for (const name of ['name', 'name_en', 'description_zh', 'description_en', 'source'])
    assert.equal(typeof metadata[name], 'string')
  assert.equal(metadata.auth_mode, 'token')
  assert.equal(metadata.minWorkbuddyVersion, '4.23.0')
  assert.deepEqual(Object.keys(config.mcpServers), ['personal-planner'])
  assert.equal(config.mcpServers['personal-planner'].type, 'streamableHttp')
  const fields = new Set(schema.fields.map(field => field.key))
  for (const match of JSON.stringify(config).matchAll(/\$\{([A-Z_]+)\}/g)) assert.ok(fields.has(match[1]))
  assert.equal(schema.fields.find(field => field.key === 'PLANNER_TOKEN').type, 'password')
  assert.equal(await readFile(new URL('dayfold-planner/SKILL.md', folder), 'utf8'),
    await readFile(new URL('skills/dayfold-planner/SKILL.md', folder), 'utf8'))
})

test('生成的WorkBuddy源码连接实际发现24工具、十天截止/关联预约/同ID修改及冲突后重预览', async t => {
  const f = await fixture(t, false)
  let server, client
  t.after(async () => {
    if (client) await client.close()
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
    await rm(f.dir, { recursive: true, force: true })
  })
  await mkdir(f.dataDir)
  const credentials = { password: randomUUID(), token: randomUUID(), widgetToken: randomUUID() }
  await writeFile(join(f.dataDir, 'credentials.json'), JSON.stringify(credentials), { mode: 0o600 })
  server = createApp({ dataDir: f.dataDir, credentials })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  // Fixture timestamps below use +08:00 working hours. Do not inherit the CI
  // host's default zone: in UTC the range ends at 10:00 and has only one slot.
  const settings = await fetch(origin + '/api/v1/settings', { method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credentials.token },
    body: JSON.stringify({ timezone: 'Asia/Shanghai' }) })
  assert.equal(settings.status, 200)
  const generated = await setupWorkBuddy({ ...f, root, apiUrl: origin + '/api/v1', apply: true })
  const connector = generated.connector
  assert.equal(JSON.stringify(connector).includes(credentials.token), false)
  client = new Client({ name: 'workbuddy-source-fixture', version: '1' })
  await client.connect(new StdioClientTransport({ command: connector.command, args: connector.args,
    cwd: f.dir, env: connector.env }))
  const tools = (await client.listTools()).tools
  assert.equal(tools.length, 24)
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(!!result.isError, false, JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  const context = await call('get_context')
  assert.equal(context.timezone, 'Asia/Shanghai')
  const tenDays = new Date(Date.parse(context.now) + 10 * 86400000).toISOString()
  const task = await call('create_task', { title: 'Synthetic report', dueAt: tenDays, estimateMinutes: 360, requestId: randomUUID() })
  assert.equal(task.dueAt, tenDays)
  const pair = await call('create_task_with_event', {
    task: { title: 'Synthetic preparation', estimateMinutes: 120 },
    event: { title: 'Synthetic linked work', startAt: '2035-01-08T09:00:00+08:00', endAt: '2035-01-08T10:00:00+08:00' },
    requestId: randomUUID(),
  })
  assert.equal(pair.event.taskId, pair.task.id)
  const appointment = await call('create_event', { title: 'Synthetic appointment', startAt: '2035-01-08T13:00:00+08:00',
    endAt: '2035-01-08T14:00:00+08:00', requestId: randomUUID() })
  assert.equal(appointment.taskId, null)
  const edited = await call('update_event', { id: appointment.id, version: appointment.version,
    changes: { title: 'Synthetic appointment edited', startAt: '2035-01-08T14:00:00+08:00', endAt: '2035-01-08T15:00:00+08:00' }, requestId: randomUUID() })
  assert.equal(edited.id, appointment.id)
  const login = await fetch(origin + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password: credentials.password }) })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const webRead = route => fetch(origin + '/api/v1/' + route, { headers: { Cookie: cookie } }).then(response => response.json())
  assert.equal((await webRead('tasks')).find(value => value.id === task.id).dueAt, tenDays)
  assert.equal((await webRead('events')).find(value => value.id === edited.id).title, edited.title)
  const options = { taskId: pair.task.id, from: '2035-01-08T09:00:00+08:00', to: '2035-01-08T18:00:00+08:00',
    timezone: context.timezone, minutes: 60, blockMinutes: 60 }
  const plan = await call('preview_schedule', options)
  assert.equal(plan.events.length, 1)
  await call('create_event', { title: 'Synthetic new conflict', startAt: plan.events[0].startAt, endAt: plan.events[0].endAt, requestId: randomUUID() })
  const blocked = await client.callTool({ name: 'apply_schedule', arguments: { events: plan.events, previewToken: plan.previewToken, confirmed: true, requestId: randomUUID() } })
  assert.equal(blocked.isError, true)
  assert.equal(JSON.parse(blocked.content[0].text).status, 409)
  const fresh = await call('preview_schedule', options)
  assert.equal(fresh.events.length, 1)
  assert.notEqual(fresh.events[0].startAt, plan.events[0].startAt)
  const request = { events: fresh.events, previewToken: fresh.previewToken, confirmed: true, requestId: randomUUID() }
  const saved = await call('apply_schedule', request)
  assert.deepEqual(await call('apply_schedule', request), saved)
  const browserEvents = await webRead('events')
  for (const value of saved) assert.ok(browserEvents.some(event => event.id === value.id))
  const db = new DatabaseSync(join(f.dataDir, 'planner.sqlite'), { readOnly: true })
  try { assert.ok(db.prepare('SELECT count(*) AS n FROM logs WHERE actor=?').get('agent:MCP:WorkBuddy').n >= 6) }
  finally { db.close() }
})
