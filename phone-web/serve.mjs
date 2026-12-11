import { spawn } from 'node:child_process'
import { existsSync, writeFileSync, readFileSync, unlinkSync, lstatSync, realpathSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { once } from 'node:events'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createWebRelay } from './relay.mjs'
import { readConfig, updateConfig, publicOrigin } from './config.mjs'
import { run as syncWidget } from '../apple/scriptable/bridge.mjs'

function binary(name, override) {
  const selected = [override, '/opt/homebrew/bin/' + name, '/usr/local/bin/' + name]
    .find(path => path && existsSync(path))
  if (!selected) throw Error('尚未安装 ' + name + '，请先完成手机网页连接设置。')
  return selected
}
function ngrokConfigured() {
  if (process.env.NGROK_AUTHTOKEN) return true
  return [
    join(homedir(), 'Library/Application Support/ngrok/ngrok.yml'),
    join(homedir(), '.config/ngrok/ngrok.yml'),
    join(homedir(), '.ngrok2/ngrok.yml'),
  ].some(path => existsSync(path))
}

function localSSHFile(value, privateKey) {
  const label = privateKey ? '专用 SSH 私钥' : 'SSH 服务器指纹文件'
  if (typeof value !== 'string' || !isAbsolute(value) || /[\x00-\x1f\x7f%$"\\]/.test(value))
    throw Error('请配置有效的本机' + label + '绝对路径。')
  try {
    const info = lstatSync(value)
    if (!info.isFile() || !info.size ||
        (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
        (info.mode & (privateKey ? 0o077 : 0o022)))
      throw Error('unsafe')
    const actual = realpathSync(value)
    if (/[\x00-\x1f\x7f%$"\\]/.test(actual)) throw Error('unsafe')
    return actual
  } catch { throw Error('请检查本机' + label + '是否为自己的普通文件，且权限安全。') }
}
export function sshSettings(settings) {
  const value = settings.ssh
  const port = n => Number.isInteger(n) && n >= 1 && n <= 65535
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.host !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(value.host) ||
      typeof value.user !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(value.user) ||
      !port(value.port) || !port(value.remotePort))
    throw Error('请配置自己的 SSH 主机、专用用户和有效端口。')
  let origin
  try { origin = publicOrigin(value.origin || settings.origin) }
  catch { throw Error('请配置有效的 SSH 公开 HTTPS 地址。') }
  const identityFile = localSSHFile(value.identityFile, true)
  const knownHostsFile = localSSHFile(value.knownHostsFile, false)
  if (identityFile === knownHostsFile) throw Error('SSH 私钥与服务器指纹必须使用不同的本机文件。')
  return { ...value, origin, identityFile, knownHostsFile }
}
function sshArguments(settings, localPort) {
  return ['-F', '/dev/null', '-NT', '-v',
    ...['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no',
      'IdentitiesOnly=yes', 'IdentityAgent=none', 'PasswordAuthentication=no',
      'KbdInteractiveAuthentication=no', 'PreferredAuthentications=publickey',
      'ExitOnForwardFailure=yes', 'ServerAliveInterval=30', 'ServerAliveCountMax=3',
      'ConnectTimeout=10', 'ForwardAgent=no', 'PermitLocalCommand=no',
      'GlobalKnownHostsFile=/dev/null',
      'UserKnownHostsFile="' + settings.knownHostsFile + '"',
    ].flatMap(option => ['-o', option]),
    '-p', String(settings.port), '-i', settings.identityFile,
    '-R', '127.0.0.1:' + settings.remotePort + ':127.0.0.1:' + localPort,
    settings.user + '@' + settings.host,
  ]
}
function sshForwardReady(line, settings, localPort) {
  const match = /^(?:debug1:\s*)?remote forward success for: listen 127\.0\.0\.1(?::(\d+)| port (\d+))(?:, connect 127\.0\.0\.1(?::(\d+)| port (\d+)))?\s*$/.exec(line)
  return !!match && Number(match[1] || match[2]) === settings.remotePort &&
    (!(match[3] || match[4]) || Number(match[3] || match[4]) === localPort)
}

// spawnProcess/sync are dependency seams for local tests; CLI always uses the
// system SSH binary and never accepts an executable from JSON or environment.
export async function startPhoneWeb({ dataDir, backendPort = 4173, relayPort = 4175, resume = false, spawnProcess = spawn, sync = syncWidget } = {}) {
  const previous = readConfig(dataDir)
  if (resume && previous.enabled !== true) return
  const provider = previous.provider || 'ssh'
  let executable, ssh, sshOrigin
  if (provider === 'ssh') {
    ssh = sshSettings(previous)
    sshOrigin = ssh.origin
    executable = '/usr/bin/ssh'
  } else if (provider === 'ngrok') {
    executable = binary('ngrok', process.env.PLANNER_NGROK_BIN)
    if (!ngrokConfigured())
      throw Error('请先在本机连接自己的免费 ngrok 账号，再开启手机网页。无需把账号令牌发送到聊天。')
  } else throw Error('请先选择并配置手机网页的外网连接方式。')
  const probe = await fetch('http://127.0.0.1:' + backendPort + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(3000) })
  if (!probe.ok) throw Error('请先启动 Mac 日程助手。')
  const relay = createWebRelay({ backend: 'http://127.0.0.1:' + backendPort })
  relay.listen(relayPort, '127.0.0.1')
  try { await once(relay, 'listening') } catch (error) {
    throw Error(error.code === 'EADDRINUSE' ? '手机网页入口已在运行或端口被占用。' : '未能启动手机网页入口。')
  }
  let selected
  try {
    selected = updateConfig(dataDir, current => (current.generation || 0) !== (previous.generation || 0) ||
      (resume && current.enabled !== true) ? null : {
      ...current, enabled: true, provider, origin: null,
      ...(provider === 'ssh' ? { ssh } : {}),
      generation: resume ? (current.generation || 0) : (current.generation || 0) + 1,
    })
  } catch (error) { relay.close(); throw error }
  if (!selected) { relay.close(); return }
  const generation = selected.generation
  // Request inspection is disabled so the local ngrok inspector does not retain
  // login forms, session cookies, or personal agenda responses.
  let child
  try {
    const args = provider === 'ssh' ? sshArguments(ssh, relay.address().port) :
      ['http', '127.0.0.1:' + relay.address().port, '--url=https://', '--inspect=false', '--log=stdout', '--log-format=json']
    child = spawnProcess(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch { relay.close(); throw Error('未能启动手机网页的专用连接。') }
  let ready = false, stopping = false, buffer = '', forwardTimer, killTimer
  const runtimeFile = join(dataDir, 'iphone-web-runtime.json')
  const publish = async (value) => {
    if (ready || stopping) return
    let origin
    try { origin = publicOrigin(value) } catch { return }
    // This event is the URL assigned by the ngrok child, not a request header.
    if (provider === 'ssh' ? origin !== sshOrigin :
      !/\.(?:ngrok-free\.app|ngrok-free\.dev|ngrok\.app|ngrok\.dev|ngrok\.io)$/.test(new URL(origin).hostname)) return
    const published = updateConfig(dataDir, current => current.enabled !== true || (current.generation || 0) !== generation ? null : {
      ...current, origin,
    })
    if (!published) return stop()
    relay.setOrigin(origin)
    writeFileSync(runtimeFile, JSON.stringify({ pid: process.pid, origin, startedAt: new Date().toISOString() }), { mode: 0o600 })
    ready = true
    clearTimeout(deadline)
    console.log(JSON.stringify({ ready: true, origin, provider }))
    try { await sync('sync', { dataDir, port: backendPort }) } catch {
      console.error('外网入口已启动，小组件链接稍后由后台同步。')
    }
  }
  const messages = provider === 'ssh' ? child.stderr : child.stdout
  messages.setEncoding('utf8')
  messages.on('data', chunk => {
    buffer += chunk
    if (buffer.length > 65536) buffer = buffer.slice(-32768)
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
      try {
        if (provider === 'ssh') {
          if (!forwardTimer && !ready && sshForwardReady(line.replace(/\r$/, ''), ssh, relay.address().port)) {
            // A spawn event or a short-lived SSH process is not a ready tunnel.
            forwardTimer = setTimeout(() => {
              if (!stopping && child.exitCode === null && child.signalCode === null)
                void publish(sshOrigin).catch(() => stop('未能保存手机网页连接设置。'))
            }, 150)
          }
          continue
        }
        const event = JSON.parse(line)
        if (typeof event.url === 'string' && event.url.startsWith('https://'))
          void publish(event.url).catch(() => stop('未能保存手机网页连接设置。'))
      } catch { /* Never echo raw provider logs or credentials. */ }
    }
  })
  if (provider === 'ssh') child.stdout.resume()
  else child.stderr.resume()
  const stop = (message) => {
    if (stopping) return
    stopping = true
    clearTimeout(deadline); clearTimeout(forwardTimer); clearInterval(monitor)
    process.removeListener('SIGTERM', onSignal); process.removeListener('SIGINT', onSignal)
    if (message) { console.error(message); process.exitCode = 1 }
    child.kill('SIGTERM')
    if (child.exitCode === null && child.signalCode === null) {
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000)
      killTimer.unref()
    }
    relay.close(); relay.closeAllConnections()
    try {
      if (JSON.parse(readFileSync(runtimeFile, 'utf8')).pid === process.pid) unlinkSync(runtimeFile)
    } catch { /* A previous instance must not remove another runtime's state. */ }
  }
  child.on('error', () => stop('未能启动手机网页的专用连接。'))
  relay.on('error', () => stop('手机网页入口已停止，请稍后重试。'))
  child.on('exit', () => {
    clearTimeout(killTimer)
    stop(ready ? '手机外网连接已停止，将由 Mac 助手重试。' : '专用连接未能建立，请检查本机配置与网络设置。')
  })
  const deadline = setTimeout(() => stop('外网连接等待超时，请检查本机连接配置和网络。'), 30000)
  const parent = Number(process.env.PLANNER_PARENT_PID)
  const monitor = setInterval(() => {
    try {
      const settings = readConfig(dataDir)
      if (settings.enabled !== true || (settings.generation || 0) !== generation) return stop()
      if (Number.isSafeInteger(parent) && parent > 1) process.kill(parent, 0)
    } catch { stop() }
  }, 1500)
  monitor.unref()
  const onSignal = () => stop()
  process.once('SIGTERM', onSignal); process.once('SIGINT', onSignal)
  return { relay, child, stop }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dataDir = process.env.PLANNER_DATA_DIR || fileURLToPath(new URL('../.planner/', import.meta.url))
  try {
    const mode = process.argv[2]
    if (mode === 'status') {
      const settings = readConfig(dataDir)
      let running = false
      try { const record = JSON.parse(readFileSync(join(dataDir, 'iphone-web-runtime.json'), 'utf8')); if (Number.isSafeInteger(record.pid) && record.pid > 1) { process.kill(record.pid, 0); running = true } } catch {}
      console.log(JSON.stringify({ enabled: !!settings.enabled, running, origin: settings.origin || null }))
    } else if (mode === 'disable') {
      updateConfig(dataDir, previous => ({ ...previous, enabled: false, origin: null, generation: (previous.generation || 0) + 1 }))
      try { await syncWidget('sync', { dataDir, port: Number(process.env.PORT || 4173) }) } catch {}
      console.log('已关闭手机网页入口，并请求移除小组件编辑链接。')
    } else if (mode === 'start') {
      await startPhoneWeb({ dataDir, backendPort: Number(process.env.PORT || 4173), resume: process.argv.includes('--resume') })
    } else throw Error('用法：serve.mjs start [--resume]、status 或 disable')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
