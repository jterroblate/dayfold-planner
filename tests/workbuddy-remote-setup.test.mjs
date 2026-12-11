import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConnector, buildRemoteConnector, remoteApiUrl, setupWorkBuddy } from '../mcp/workbuddy/setup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const setupScript = fileURLToPath(new URL('../mcp/workbuddy/setup.mjs', import.meta.url))
const apiUrl = 'https://app.example.com/api/v1'

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'dayfold remote '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, configDir: join(dir, 'user config'), dataDir: join(dir, 'must not create database'), tokenFile: join(dir, 'private-token.json') }
}
async function command(args, env = {}) {
  const child = spawn(process.execPath, [setupScript, ...args], {
    env: { ...process.env, WORKBUDDY_CONFIG_DIR: '', CODEBUDDY_CONFIG_DIR: '', PLANNER_API_URL: '', PLANNER_TOKEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', value => { stdout += value })
  child.stderr.on('data', value => { stderr += value })
  const [code] = await once(child, 'exit')
  return { code, stdout, stderr }
}
const noSecret = (result, ...secrets) => {
  const output = typeof result === 'string' ? result : JSON.stringify(result)
  for (const secret of secrets) assert.ok(!output.includes(secret), 'secret must not appear in preview or errors')
}

test('remote connector accepts a platform HTTPS origin and matches the shipped WorkBuddy HTTP shape', async () => {
  const token = randomUUID()
  assert.equal(remoteApiUrl(apiUrl + '/'), apiUrl)
  const connector = buildRemoteConnector({ apiUrl: apiUrl + '/', token })
  const template = JSON.parse(await readFile(new URL('../mcp/workbuddy/mcp.json', import.meta.url), 'utf8'))
    .mcpServers['personal-planner']
  assert.deepEqual(connector, JSON.parse(JSON.stringify(template)
    .replaceAll('${PLANNER_BASE_URL}', 'https://app.example.com').replaceAll('${PLANNER_TOKEN}', token)))
  assert.deepEqual(buildConnector({ apiUrl, token, nodePath: 'not-needed-remotely' }), connector)
  for (const url of [
    'http://app.example.com/api/v1', 'file:///api/v1',
    'https://user:secret@app.example.com/api/v1', 'https://app.example.com/api/v1?token=secret',
    'https://app.example.com/api/v1#secret', 'https://app.example.com/api/v1?',
    'https://app.example.com/p/123/api/v1', 'https://app.example.com/p/123',
    'https://app.example.com/api/v1/../v1', 'https://app.example.com/api/\nv1',
    'https://app.example.com',
  ]) {
    // Dot path segments normalize to /api/v1, so these are rejected explicitly
    // by source validation instead of accidentally selecting a different app.
    assert.throws(() => remoteApiUrl(url), undefined, url)
  }
})

test('remote preview reads only JSON.token, redacts all secrets and creates no config or local database', async t => {
  const f = await fixture(t)
  const keys = { token: randomUUID(), password: randomUUID(), widgetToken: randomUUID() }
  await writeFile(f.tokenFile, JSON.stringify(keys), { mode: 0o600 })
  const plan = await setupWorkBuddy({ ...f, root, apiUrl, nodePath: 'no-local-node-required' })
  assert.equal(plan.applied, false)
  assert.equal(plan.mode, 'remote')
  assert.equal(plan.tokenSource, 'private_file')
  assert.equal(plan.connector.url, 'https://app.example.com/mcp')
  assert.equal(plan.connector.headers.Authorization, 'Bearer [redacted]')
  assert.equal(Object.hasOwn(plan.connector, 'command'), false)
  assert.equal(Object.hasOwn(plan.connector, 'env'), false)
  noSecret(plan, ...Object.values(keys))
  assert.deepEqual(await readdir(f.dir), ['private-token.json'])
})

test('remote apply preserves other settings, writes private real token, installs Skill and handles rotation with backup', async t => {
  const f = await fixture(t)
  const token = randomUUID(), unrelated = randomUUID()
  await writeFile(f.tokenFile, token + '\n', { mode: 0o600 })
  await mkdir(f.configDir)
  const original = { theme: 'system', mcpServers: { unrelated: { command: 'keep', token: unrelated } } }
  await writeFile(join(f.configDir, 'mcp.json'), JSON.stringify(original))
  const options = { ...f, root, apiUrl, apply: true }
  const result = await setupWorkBuddy(options)
  assert.equal(result.applied, true)
  noSecret(result, token, unrelated)
  const saved = JSON.parse(await readFile(result.configFile, 'utf8'))
  assert.equal(saved.theme, 'system')
  assert.deepEqual(saved.mcpServers.unrelated, original.mcpServers.unrelated)
  assert.equal(saved.mcpServers['personal-planner'].headers.Authorization, 'Bearer ' + token)
  assert.equal(saved.mcpServers['personal-planner'].type, 'streamableHttp')
  assert.equal(saved.mcpServers['personal-planner'].url, 'https://app.example.com/mcp')
  assert.equal(await readFile(result.skillFile, 'utf8'),
    await readFile(new URL('../mcp/workbuddy/dayfold-planner/SKILL.md', import.meta.url), 'utf8'))
  await assert.rejects(stat(f.dataDir), { code: 'ENOENT' })
  if (process.platform !== 'win32') assert.equal((await stat(result.configFile)).mode & 0o777, 0o600)
  const before = (await stat(result.configFile)).mtimeMs
  const repeat = await setupWorkBuddy(options)
  assert.equal(repeat.configChanged, false)
  assert.equal(repeat.skillChanged, false)
  assert.equal((await stat(result.configFile)).mtimeMs, before)
  const rotated = randomUUID()
  await writeFile(f.tokenFile, JSON.stringify({ token: rotated }))
  const preview = await setupWorkBuddy({ ...options, apply: false })
  assert.equal(preview.conflict, true)
  noSecret(preview, token, rotated, unrelated)
  await assert.rejects(setupWorkBuddy(options), /--replace/)
  assert.equal((await stat(result.configFile)).mtimeMs, before)
  const replaced = await setupWorkBuddy({ ...options, replace: true })
  noSecret(replaced, token, rotated, unrelated)
  const backup = JSON.parse(await readFile(join(replaced.backupDirectory, 'mcp.json'), 'utf8'))
  assert.equal(backup.mcpServers['personal-planner'].headers.Authorization, 'Bearer ' + token)
  if (process.platform !== 'win32') {
    assert.equal((await stat(replaced.backupDirectory)).mode & 0o777, 0o700)
    assert.equal((await stat(join(replaced.backupDirectory, 'mcp.json'))).mode & 0o777, 0o600)
  }
  const updated = JSON.parse(await readFile(result.configFile, 'utf8'))
  assert.equal(updated.mcpServers['personal-planner'].headers.Authorization, 'Bearer ' + rotated)
  assert.deepEqual(updated.mcpServers.unrelated, original.mcpServers.unrelated)
})

test('CLI can use remote PLANNER_API_URL and PLANNER_TOKEN without printing token or making an empty local store', async t => {
  const f = await fixture(t), token = randomUUID()
  const env = { WORKBUDDY_CONFIG_DIR: f.configDir, PLANNER_API_URL: '  ' + apiUrl + '  ', PLANNER_TOKEN: '  ' + token + '  ', PLANNER_DATA_DIR: f.dataDir }
  const preview = await command([], env)
  assert.equal(preview.code, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).mode, 'remote')
  assert.equal(JSON.parse(preview.stdout).tokenSource, 'environment')
  noSecret(preview, token)
  assert.deepEqual(await readdir(f.dir), [])
  const applied = await command(['--apply'], env)
  assert.equal(applied.code, 0, applied.stderr)
  noSecret(applied, token)
  const config = JSON.parse(await readFile(join(f.configDir, 'mcp.json'), 'utf8'))
  assert.equal(config.mcpServers['personal-planner'].headers.Authorization, 'Bearer ' + token)
  await assert.rejects(stat(f.dataDir), { code: 'ENOENT' })
})

test('CLI token file overrides environment; malformed or password-only file never falls back to another secret', async t => {
  const f = await fixture(t), token = randomUUID(), other = randomUUID()
  const args = ['--api-url', apiUrl, '--token-file', f.tokenFile, '--config-dir', f.configDir]
  await writeFile(f.tokenFile, token, { mode: 0o600 })
  const env = { PLANNER_API_URL: 'http://wrong.example.com', PLANNER_TOKEN: other }
  const applied = await command([...args, '--apply'], env)
  assert.equal(applied.code, 0, applied.stderr)
  noSecret(applied, token, other)
  assert.equal(JSON.parse(await readFile(join(f.configDir, 'mcp.json'), 'utf8'))
    .mcpServers['personal-planner'].headers.Authorization, 'Bearer ' + token)
  for (const invalid of ['', JSON.stringify({ password: token, widgetToken: other }), '{"token":',
    JSON.stringify({ token: ['wrong'] }), JSON.stringify({ token: token + '\n' + other }), 'Bearer ' + token]) {
    await writeFile(f.tokenFile, invalid)
    const failed = await command(args, env)
    assert.equal(failed.code, 1)
    noSecret(failed, token, other)
    assert.match(failed.stderr, /Agent 令牌文件/)
  }
})

test('remote validation is fail-closed for missing token, unsupported URLs and token-file misuse', async t => {
  const f = await fixture(t)
  const empty = await command(['--api-url', apiUrl, '--config-dir', f.configDir])
  assert.equal(empty.code, 1)
  assert.match(empty.stderr, /Agent 令牌/)
  for (const value of ['http://app.example.com/api/v1', 'https://app.example.com/p/123', 'https://app.example.com/api/v1?token=secret']) {
    const failed = await command(['--api-url', value, '--token-file', f.tokenFile, '--config-dir', f.configDir])
    assert.equal(failed.code, 1)
    assert.match(failed.stderr, /远程服务/)
    assert.ok(!failed.stderr.includes('secret'))
  }
  const wrongMode = await command(['--api-url', 'http://127.0.0.1:4173/api/v1', '--token-file', f.tokenFile, '--config-dir', f.configDir])
  assert.equal(wrongMode.code, 1)
  assert.match(wrongMode.stderr, /仅用于远程/)
  assert.deepEqual(await readdir(f.dir), [])
})

test('remote token files must be unlinked ordinary private files and unsafe file errors do not echo contents', async t => {
  if (process.platform === 'win32') return t.skip('POSIX permissions and symlinks')
  const f = await fixture(t), token = randomUUID()
  const target = join(f.dir, 'actual-token')
  await writeFile(target, token, { mode: 0o600 })
  await symlink(target, f.tokenFile)
  await assert.rejects(setupWorkBuddy({ ...f, root, apiUrl }), error => {
    noSecret(error.message, token)
    return /令牌文件/.test(error.message)
  })
  await rm(f.tokenFile)
  await writeFile(f.tokenFile, token, { mode: 0o644 })
  await assert.rejects(setupWorkBuddy({ ...f, root, apiUrl }), /权限须为/)
  assert.deepEqual((await readdir(f.dir)).sort(), ['actual-token', 'private-token.json'])
})
