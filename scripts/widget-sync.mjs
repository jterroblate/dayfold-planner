// Foreground Mac-to-iCloud export; remote servers require explicit HTTPS and
// a separate read-only token in the environment, never a command-line secret.
import { mkdir } from 'node:fs/promises'
import { defaultDataDir } from '../server/db.mjs'
import { run, widgetApiBase } from '../apple/scriptable/bridge.mjs'

const args = process.argv.slice(2)
if (args.some(arg => !['--watch', '--disable', '--status'].includes(arg)) ||
    args.filter(arg => ['--disable', '--status'].includes(arg)).length > 1) {
  console.error('用法：npm run widget:sync -- [--watch | --disable | --status]')
  process.exit(1)
}
if (process.env.PLANNER_WIDGET_API_URL) {
  widgetApiBase(process.env.PLANNER_WIDGET_API_URL)
  if (!process.env.PLANNER_WIDGET_TOKEN) throw Error('远程同步需要本机环境中的只读 PLANNER_WIDGET_TOKEN。')
}
await mkdir(defaultDataDir, { recursive: true, mode: 0o700 })
const selected = args.includes('--disable') ? 'disable' : args.includes('--status') ? 'status' : 'enable-week'
console.log(JSON.stringify(await run(selected)))
if (args.includes('--watch') && selected === 'enable-week') {
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try { await run('sync'); console.log('摘要同步检查完成。') }
    catch { console.error('摘要同步暂未完成，请检查服务、权限及 iCloud 状态。') }
    finally { busy = false }
  }, 120_000)
  const stop = () => clearInterval(timer)
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
}
