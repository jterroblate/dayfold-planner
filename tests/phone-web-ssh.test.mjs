import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, chmod, symlink, realpath, rm, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readConfig, updateConfig } from '../phone-web/config.mjs'
import { startPhoneWeb } from '../phone-web/serve.mjs'

const origin = 'https://planner.example.com'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function eventually(check) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(20)
  }
  assert.fail('专用连接状态未按预期改变')
}
async function exists(file) {
  try { await access(file); return true } catch { return false }
}
async function fixture(t, { mode = 'colon', delay = 20, healthDelay = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'planner-ssh-test-'))
  const keyDir = join(dir, 'Application Support', 'phone-web-ssh')
  await mkdir(keyDir, { recursive: true })
  const identityFile = join(keyDir, 'id_ed25519')
  const knownHostsFile = join(keyDir, 'known_hosts')
  await writeFile(identityFile, 'temporary mock private key only\n', { mode: 0o600 })
  await writeFile(knownHostsFile, 'temporary mock host key only\n', { mode: 0o600 })
  const config = {
    provider: 'ssh', enabled: false, origin, generation: 0,
    ssh: { host: '203.0.113.10', user: 'planner-tunnel', port: 22, remotePort: 44175, identityFile, knownHostsFile },
  }
  updateConfig(dir, () => config)
  const mockFile = join(dir, 'mock-ssh.mjs')
  await writeFile(mockFile, `
    const args = process.argv.slice(2);
    const forward = args[args.indexOf('-R') + 1].split(':');
    const local = Number(forward[3]);
    const mode = process.env.MOCK_SSH_MODE;
    // These raw logs must never be echoed or treated as readiness.
    process.stdout.write(JSON.stringify({url:'${origin}'}) + '\\n');
    process.stderr.write('debug1: mock password=must-not-echo cookie=must-not-echo\\n');
    setTimeout(() => {
      let line;
      if (mode === 'colon' || mode === 'early-exit') line = 'debug1: remote forward success for: listen 127.0.0.1:44175, connect 127.0.0.1:' + local;
      if (mode === 'space') line = 'debug1: remote forward success for: listen 127.0.0.1 port 44175';
      if (mode === 'wrong-port') line = 'debug1: remote forward success for: listen 127.0.0.1:44176, connect 127.0.0.1:' + local;
      if (mode === 'wrong-local') line = 'debug1: remote forward success for: listen 127.0.0.1:44175, connect 127.0.0.1:' + (local + 1);
      if (line) process.stderr.write(line + '\\n');
      if (mode === 'early-exit') setTimeout(() => process.exit(255), 10);
    }, Number(process.env.MOCK_SSH_DELAY));
    setInterval(() => {}, 1000);
    process.on('SIGTERM', () => process.exit(0));
  `)
  let probes = 0, syncs = 0, handle
  const backend = createServer((req, res) => {
    probes++
    backend.emit('health-probe')
    setTimeout(() => res.end('{"ok":true}'), healthDelay)
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const calls = []
  const output = []
  t.mock.method(console, 'log', value => output.push(String(value)))
  t.mock.method(console, 'error', value => output.push(String(value)))
  const oldParent = process.env.PLANNER_PARENT_PID
  const oldExitCode = process.exitCode
  delete process.env.PLANNER_PARENT_PID
  const options = {
    dataDir: dir, backendPort: backend.address().port, relayPort: 0,
    sync: async () => { syncs++ },
    spawnProcess: (file, args, spawnOptions) => {
      calls.push({ file, args, options: spawnOptions })
      assert.equal(file, '/usr/bin/ssh', '测试绝不能执行真实 SSH')
      return spawn(process.execPath, [mockFile, ...args], {
        ...spawnOptions, env: { NODE_NO_WARNINGS: '1', MOCK_SSH_MODE: mode, MOCK_SSH_DELAY: String(delay) },
      })
    },
  }
  t.after(async () => {
    handle?.stop()
    if (handle?.child.exitCode === null && handle?.child.signalCode === null)
      await once(handle.child, 'exit')
    if (handle?.relay.listening) {
      const closed = once(handle.relay, 'close')
      handle.relay.close(); handle.relay.closeAllConnections()
      await closed
    }
    const closed = once(backend, 'close')
    backend.close(); backend.closeAllConnections()
    await closed
    if (oldParent === undefined) delete process.env.PLANNER_PARENT_PID
    else process.env.PLANNER_PARENT_PID = oldParent
    process.exitCode = oldExitCode
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, config, backend, calls, output, options,
    probes: () => probes, syncs: () => syncs,
    start: async (extra = {}) => handle = await startPhoneWeb({ ...options, ...extra }),
  }
}

test('SSH 未授权 resume 不启动，服务器、用户、端口与本机文件严格验证', async t => {
  const f = await fixture(t)
  assert.equal(readConfig(join(f.dir, 'unconfigured')).provider, 'ssh')
  assert.equal(await f.start({ resume: true }), undefined)
  assert.equal(f.probes(), 0)
  const invalid = [
    { ...f.config, origin: 'http://planner.example.com' },
    { ...f.config, ssh: { ...f.config.ssh, user: 'bad@host' } },
    { ...f.config, ssh: { ...f.config.ssh, host: '-oProxyCommand=bad' } },
    { ...f.config, ssh: { ...f.config.ssh, port: 0 } },
    { ...f.config, ssh: { ...f.config.ssh, remotePort: 65536 } },
    { ...f.config, ssh: { ...f.config.ssh, identityFile: 'relative-key' } },
    { ...f.config, ssh: { ...f.config.ssh, knownHostsFile: f.config.ssh.knownHostsFile + '\nProxyCommand=bad' } },
    { ...f.config, ssh: { ...f.config.ssh, knownHostsFile: f.config.ssh.identityFile } },
  ]
  const linked = join(f.dir, 'key-link')
  await symlink(f.config.ssh.identityFile, linked)
  invalid.push({ ...f.config, ssh: { ...f.config.ssh, identityFile: linked } })
  for (const state of invalid) {
    updateConfig(f.dir, () => state)
    await assert.rejects(f.start(), /SSH|专用|日程域名/)
  }
  updateConfig(f.dir, () => f.config)
  await chmod(f.config.ssh.identityFile, 0o644)
  await assert.rejects(f.start(), /权限安全/)
  await chmod(f.config.ssh.identityFile, 0o600)
  await chmod(f.config.ssh.knownHostsFile, 0o666)
  await assert.rejects(f.start(), /权限安全/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.probes(), 0)
  assert.equal(readConfig(f.dir).enabled, false)
})

test('指定远程转发成功且持续存活后才发布固定 origin，SSH 参数不受用户配置影响', async t => {
  for (const mode of ['colon', 'space']) await t.test(mode, async t => {
    const f = await fixture(t, { mode })
    const handle = await f.start()
    assert.equal(readConfig(f.dir).origin, null)
    assert.equal(f.syncs(), 0)
    await eventually(() => f.syncs() === 1)
    const state = readConfig(f.dir)
    assert.equal(state.provider, 'ssh')
    assert.equal(state.origin, origin)
    const runtime = JSON.parse(await readFile(join(f.dir, 'iphone-web-runtime.json'), 'utf8'))
    assert.equal(runtime.origin, origin)
    const [{ file, args, options }] = f.calls
    assert.equal(file, '/usr/bin/ssh')
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe'])
    assert.deepEqual(args.slice(0, 4), ['-F', '/dev/null', '-NT', '-v'])
    for (const flag of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'IdentitiesOnly=yes', 'PasswordAuthentication=no', 'ExitOnForwardFailure=yes', 'ServerAliveInterval=30', 'ServerAliveCountMax=3', 'ConnectTimeout=10'])
      assert.ok(args.includes(flag), flag)
    assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:44175:127.0.0.1:' + handle.relay.address().port)
    assert.equal(args[args.indexOf('-i') + 1], await realpath(f.config.ssh.identityFile))
    assert.ok(args.includes('UserKnownHostsFile="' + await realpath(f.config.ssh.knownHostsFile) + '"'))
    assert.equal(args.at(-1), 'planner-tunnel@203.0.113.10')
    assert.ok(f.output.some(line => JSON.parse(line).provider === 'ssh'))
    assert.ok(!f.output.join('\n').includes('must-not-echo'))
  })
})

test('spawn、无成功消息、错误远程端口或错误本机端口不能假报就绪', async t => {
  for (const mode of ['silent', 'wrong-port', 'wrong-local']) await t.test(mode, async t => {
    const f = await fixture(t, { mode })
    const handle = await f.start()
    await sleep(300)
    assert.equal(handle.child.exitCode, null)
    assert.equal(readConfig(f.dir).origin, null)
    assert.equal(f.syncs(), 0)
    assert.equal(await exists(join(f.dir, 'iphone-web-runtime.json')), false)
    assert.deepEqual(f.output, [])
  })
})

test('转发刚成功就退出的 SSH 不发布地址，并关闭 relay', async t => {
  const f = await fixture(t, { mode: 'early-exit' })
  const handle = await f.start()
  await eventually(() => handle.child.exitCode !== null)
  await eventually(() => !handle.relay.listening)
  assert.equal(readConfig(f.dir).origin, null)
  assert.equal(f.syncs(), 0)
  assert.equal(await exists(join(f.dir, 'iphone-web-runtime.json')), false)
  assert.ok(!f.output.join('\n').includes('must-not-echo'))
  assert.ok(!f.output.some(line => line.startsWith('{"ready":true')))
})

test('连接途中和健康探测途中关闭，旧 SSH 启动均不能重新启用', async t => {
  await t.test('等待成功日志时取消', async t => {
    const f = await fixture(t, { delay: 250 })
    const handle = await f.start()
    updateConfig(f.dir, state => ({ ...state, enabled: false, origin: null, generation: state.generation + 1 }))
    await eventually(() => handle.child.exitCode !== null)
    assert.equal(readConfig(f.dir).enabled, false)
    assert.equal(readConfig(f.dir).origin, null)
    assert.equal(f.syncs(), 0)
  })
  await t.test('健康检查时取消', async t => {
    const f = await fixture(t, { healthDelay: 200 })
    const health = once(f.backend, 'health-probe')
    const starting = f.start()
    await health
    updateConfig(f.dir, state => ({ ...state, enabled: false, origin: null, generation: state.generation + 1 }))
    assert.equal(await starting, undefined)
    assert.equal(f.calls.length, 0)
    assert.equal(readConfig(f.dir).enabled, false)
  })
})

test('父进程退出后停止 SSH 和 relay，保留已授权重试设置', async t => {
  const f = await fixture(t)
  const parent = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
  const parentExit = once(parent, 'exit')
  t.after(async () => { if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL'); await parentExit })
  process.env.PLANNER_PARENT_PID = String(parent.pid)
  const handle = await f.start()
  await eventually(() => f.syncs() === 1)
  parent.kill('SIGKILL')
  await parentExit
  await eventually(() => handle.child.exitCode !== null)
  assert.equal(handle.relay.listening, false)
  assert.equal(readConfig(f.dir).enabled, true)
  assert.equal(await exists(join(f.dir, 'iphone-web-runtime.json')), false)
})
