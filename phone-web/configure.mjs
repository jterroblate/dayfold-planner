// Configure a server owned by this installation; never opens a network connection.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultDataDir } from '../server/db.mjs'
import { readConfig, updateConfig } from './config.mjs'
import { sshSettings } from './serve.mjs'

export function configure(args, dataDir = defaultDataDir) {
  const values = {}, fields = new Set(['origin', 'host', 'user', 'port', 'remote-port', 'identity', 'known-hosts'])
  let apply = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') { apply = true; continue }
    const key = args[i].replace(/^--/, '')
    if (!args[i].startsWith('--') || !fields.has(key) || values[key] !== undefined || !args[i + 1] || args[i + 1].startsWith('--'))
      throw Error('仅接受 --origin --host --user --port --remote-port --identity --known-hosts 和 --apply。')
    values[key] = args[++i]
  }
  const previous = readConfig(dataDir)
  if (previous.enabled === true) throw Error('请先关闭现有手机连接，再调整服务器配置。')
  const selected = sshSettings({ origin: values.origin, ssh: {
    host: values.host, user: values.user, port: Number(values.port || 22),
    remotePort: Number(values['remote-port'] || 44175),
    identityFile: resolve(values.identity || ''), knownHostsFile: resolve(values['known-hosts'] || ''),
  } })
  if (apply) updateConfig(dataDir, current => {
    if (current.enabled === true) throw Error('连接状态已改变，请先关闭现有连接。')
    return { ...current, provider: 'ssh', enabled: false, origin: selected.origin,
      ssh: selected, generation: (current.generation || 0) + 1 }
  })
  return { applied: apply, provider: 'ssh', origin: selected.origin, host: selected.host,
    port: selected.port, remotePort: selected.remotePort }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(configure(process.argv.slice(2)))) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
