import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:https'
import { createBridge, chooseInterface, identity, pairingCode, privateIP } from '../apple/lan/bridge.mjs'

test('iPhone relay restricts data, accepts only its own read token and retains the certificate on restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'planner-lan-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pair=identity(dir,'127.0.0.1')
  assert.deepEqual(identity(dir,'127.0.0.1'),pair)
  const called=[]
  const bridge=createBridge({identity:pair,ip:'127.0.0.1',prefix:8,load:async path=>{
    called.push(path)
    return path==='settings'?{timezone:'Asia/Shanghai',theme:'light'}:[{id:'test',title:'今日课程',description:'不用于小组件的备注'}]
  }})
  bridge.listen(0,'127.0.0.1')
  await once(bridge,'listening')
  t.after(async()=>{bridge.closeAllConnections();await new Promise(ok=>bridge.close(ok))})
  const port=bridge.address().port
  assert.ok(pairingCode(pair,'203.0.113.12',4174).startsWith('dayfold-pair://203.0.113.12:4174#'))
  const send=(path,method='GET',token=pair.token)=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method,ca:pair.cert,headers:{Authorization:'Bearer '+token}},res=>{
      const chunks=[]
      res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks))}))
    })
    req.on('error',reject);req.end()
  })
  assert.equal((await send('/api/v1/tasks','GET','unpaired')).status,401)
  assert.equal((await send('/api/v1/tasks','POST')).status,405)
  assert.equal((await send('/mcp')).status,404)
  assert.equal((await send('/api/v1/logs')).status,404)
  assert.equal((await send('/api/v1/tasks?all=1')).status,404)
  assert.deepEqual((await send('/api/v1/tasks')).data,[{id:'test',title:'今日课程'}])
  assert.deepEqual((await send('/api/v1/settings')).data,{timezone:'Asia/Shanghai'})
  assert.deepEqual(called,['tasks','settings'])
  assert.equal(privateIP('0.0.0.0'),false);assert.equal(privateIP('100.64.0.1'),false)
  assert.throws(()=>chooseInterface([{name:'en0',address:'203.0.113.32'}],'0.0.0.0'))
})
