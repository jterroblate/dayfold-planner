import { spawnSync } from 'node:child_process'
import { defaultDataDir, openStore, secret, hash } from './db.mjs'

const port = Number(process.env.PORT ?? 4173)
const base = 'http://127.0.0.1:' + port
try {
  const ping = await fetch(base + '/api/v1/session', {
    signal: AbortSignal.timeout(2000),
  })
  if (typeof (await ping.json()).authenticated !== 'boolean')
    throw new Error('unexpected service')
} catch {
  console.error(
    '本机日程服务尚未启动。请先运行 npm start，再执行本机登录命令。',
  )
  process.exit(1)
}
const db = openStore(defaultDataDir)
const ticket = secret()
db.prepare('INSERT INTO tickets VALUES (?,?)').run(
  hash(ticket),
  Date.now() + 120_000,
)
db.close()
const url = base + '/open?ticket=' + ticket
if (process.argv.includes('--url')) {
  console.log(url)
} else {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32'
        : 'xdg-open'
  const args =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  const opened = spawnSync(command, args, { stdio: 'inherit' })
  if (opened.status !== 0) {
    console.error(
      '无法打开默认浏览器。请在本机运行 node server/open.mjs --url 并打开输出的一次性链接。',
    )
    process.exitCode = 1
  }
}
