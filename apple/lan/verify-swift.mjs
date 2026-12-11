// Compile and run the real Foundation/Security client, connected only to loopback fixtures.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pairingCode, identity, createBridge } from './bridge.mjs'

const run=promisify(execFile)
const dir=mkdtempSync(join(tmpdir(),'dayfold-pair-test-'))
const task=(id,fields={})=>({
  id,title:id,status:'todo',startAt:null,dueAt:null,createdAt:'2030-01-01T00:00:00Z',
  progress:0,description:'不传给小组件',...fields
})
const tasks=[
  task('收件箱'),task('明天启动',{startAt:'2030-01-09T16:00:00Z'}),
  task('未来截止',{dueAt:'2030-01-10T16:00:00Z'}),task('进行中的课题',{status:'in_progress'}),
  task('今日截止',{dueAt:'2030-01-09T15:59:59Z'}),task('逾期',{dueAt:'2030-01-08T10:00:00Z',progress:40}),
  task('关联跨日'),task('已完成',{status:'completed',dueAt:'2030-01-06T09:00:00Z'}),
  task('已取消',{status:'cancelled',startAt:'2030-01-07T10:00:00Z'}),task('今日启用',{startAt:'2030-01-09T15:59:00Z'})
]
const events=[
  {id:'night',title:'跨午夜',taskId:'关联跨日',startAt:'2030-01-09T15:10:00Z',endAt:'2030-01-09T16:10:00Z'},
  {id:'ongoing',title:'正在开会',taskId:null,startAt:'2030-01-09T14:30:00Z',endAt:'2030-01-09T15:05:00Z'},
  {id:'finished',title:'已结束日程',taskId:null,startAt:'2030-01-09T14:00:00Z',endAt:'2030-01-09T15:00:00Z'}
]
let bridge
try {
  const pair=identity(dir,'127.0.0.1')
  bridge=createBridge({identity:pair,ip:'127.0.0.1',prefix:8,load:async(path)=>{
    if (path==='settings') return {timezone:'Asia/Shanghai'}
    return path==='tasks'?tasks:events
  }})
  bridge.listen(0,'127.0.0.1')
  await once(bridge,'listening')
  const port=bridge.address().port
  const pin=pairingCode(pair,'127.0.0.1',port).split('#')[1].split('.')[0]
  const test=fileURLToPath(new URL('./VerifyWidgetFeed.swift',import.meta.url))
  const binary=join(dir,'Check')
  await run('xcrun',['swiftc','-parse-as-library',fileURLToPath(new URL('../Shared/PlannerFeed.swift',import.meta.url)),test,'-o',binary],{timeout:60000})
  const checked=await run(binary,[],{env:{...process.env,PHONE_TEST_TOKEN:pair.token,PHONE_TEST_PIN:pin,PHONE_TEST_URL:'https://127.0.0.1:'+port},timeout:20000})
  console.log(checked.stdout.trim())
} finally {
  if (bridge?.listening) {bridge.closeAllConnections();await new Promise(done=>bridge.close(done))}
  rmSync(dir,{recursive:true,force:true})
}
