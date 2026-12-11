import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { once } from 'node:events'
import { interfaces, chooseInterface, createBridge, identity, pairingCode } from './bridge.mjs'

async function run() {
  const [mode,...args] = process.argv.slice(2)
  const available=interfaces()
  if (mode==='interfaces') {console.log(JSON.stringify(available.map(({name,address})=>({name,address}))));return}
  if (mode!=='start') throw Error('用法：serve.mjs interfaces 或 serve.mjs start [--ip 局域网IPv4] [--rotate]')
  const selected = args.indexOf('--ip')
  if(selected>=0 && !args[selected+1]) throw Error('请填写 --ip 后的私网地址')
  const {address,prefix} = chooseInterface(available,selected<0 ? undefined : args[selected+1])
  const dir=process.env.PLANNER_DATA_DIR || join(homedir(),'Library/Application Support/DayfoldPlanner')
  const credentials=JSON.parse(readFileSync(join(dir,'credentials.json'),'utf8'))
  const widgetToken=process.env.PLANNER_WIDGET_TOKEN || credentials.widgetToken
  if (!widgetToken) throw Error('请先启动 Mac 日程助手')
  async function load(path) {
    const response=await fetch('http://127.0.0.1:'+(process.env.PORT || 4173)+'/api/v1/'+path,{
      headers:{Authorization:'Bearer '+widgetToken}, redirect:'error',signal:AbortSignal.timeout(5000)
    })
    if(!response.ok) throw Error('本机日程服务或只读凭据不可用')
    return response.json()
  }
  await load('settings')
  const bridge=createBridge({ip:address,prefix,load})
  const port=4174
  bridge.listen(port,address)
  await once(bridge,'listening')
  // Acquire the port before replacing keys, so a second instance cannot invalidate an active pairing.
  try {
    const pair=identity(join(dir,'iphone-lan'),address,{rotate:args.includes('--rotate')})
    bridge.configurePair(pair)
    console.log(JSON.stringify({ready:true,address:'https://'+address+':'+port,pairingCode:pairingCode(pair,address,port)}))
  } catch (error) { bridge.close(); throw error }
  function stop() {
    clearInterval(monitor)
    bridge.close()
    bridge.closeAllConnections()
  }
  const parent=Number(process.env.PLANNER_PARENT_PID)
  const monitor=setInterval(()=>{
    if (Number.isSafeInteger(parent) && parent>1) {
      try {process.kill(parent,0)} catch(error) {if(error.code==='ESRCH') stop()}
    }
    if (!interfaces().some(row=>row.address===address && row.prefix===prefix)) stop()
  },2500)
  monitor.unref()
  process.once('SIGINT',stop);process.once('SIGTERM',stop)
}
run().catch(error=>{
  console.error(error.code==='EADDRINUSE'?'局域网端口 4174 正被占用':error.message)
  process.exitCode=1
})
