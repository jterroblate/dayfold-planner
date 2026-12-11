// A local Agent can start the desktop service without opening a browser tab.
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const health = 'http://127.0.0.1:4173/healthz'
async function listening() {
  try {
    const response = await fetch(health, {signal:AbortSignal.timeout(500)})
    return response.ok && (await response.json()).ok === true
  } catch { return false }
}
if (!await listening()) {
  const app = fileURLToPath(new URL('../../../',import.meta.url))
  await new Promise((resolve,reject)=>{
    const open = spawn('/usr/bin/open',['-g',app,'--args','--agent-only'],{stdio:'ignore'})
    open.on('error',reject)
    open.on('exit',code=>code===0?resolve():reject(new Error('无法启动个人日程助手')))
  })
  const until = Date.now()+8000
  while (!await listening()) {
    if(Date.now()>=until) throw new Error('本机日程服务未就绪，请检查 4173 端口或打开个人日程助手')
    await delay(150)
  }
}
await import('./mcp/stdio.mjs')
