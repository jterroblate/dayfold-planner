import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createApp } from '../server/index.mjs'
import { grantMacWidget, hasMacWidgetGrant } from '../desktop/widget/grant.mjs'

test('Mac widget can read only after host approval, and replacing its grant revokes the previous installation', async t=>{
  process.env.PLANNER_NOTIFICATIONS = 'off'
  const dir = await mkdtemp(join(tmpdir(),'planner-widget-'))
  const credentials={password:randomUUID(),token:randomUUID(),widgetToken:randomUUID()}
  const server=createApp({dataDir:dir,credentials})
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  t.after(async()=>{const done=once(server,'close');server.close();server.closeAllConnections();await done;await rm(dir,{recursive:true,force:true})})
  const base='http://127.0.0.1:'+server.address().port
  function identity() {return 'df-widget-'+randomBytes(32).toString('hex')}
  const fingerprint = token=>createHash('sha256').update(token).digest('hex')
  const first=identity(),second=identity()
  const request=(bearer,route,method='GET')=>fetch(base+route,{method,headers:{Authorization:'Bearer '+bearer}})
  assert.equal((await request(first,'/api/v1/tasks')).status,401)
  grantMacWidget(dir,fingerprint(first))
  const file=join(dir,'mac-widget-grant.sha256')
  assert.equal((await stat(file)).mode & 0o777,0o600)
  assert.equal(await readFile(file,'utf8'),fingerprint(first))
  for (const path of ['tasks','events','settings']) assert.equal((await request(first,'/api/v1/'+path)).status,200)
  const choice = { day: '2026-11-18', selectedAt: 1794700800 }
  await writeFile(join(dir, 'mac-widget-day.json'), JSON.stringify(choice))
  assert.deepEqual((await (await request(first,'/api/v1/settings')).json()).widgetDay, choice)
  for (const token of [credentials.token, credentials.widgetToken])
    assert.equal((await (await request(token,'/api/v1/settings')).json()).widgetDay, undefined)
  assert.equal((await request(first,'/api/v1/tasks','POST')).status,403)
  assert.equal((await request(first,'/mcp','POST')).status,401)
  assert.equal(hasMacWidgetGrant(dir,first,{socket:{remoteAddress:'203.0.113.31'}},new URL(base)),false)
  assert.equal(hasMacWidgetGrant(dir,first,{socket:{remoteAddress:'127.0.0.1'}},new URL('https://outside.example')),false)
  grantMacWidget(dir,fingerprint(second))
  assert.equal((await request(first,'/api/v1/tasks')).status,401)
  assert.equal((await request(second,'/api/v1/tasks')).status,200)
})
