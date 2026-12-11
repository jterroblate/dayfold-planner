// Read-only, opt-in local interface for paired Apple clients.
import { createServer } from 'node:https'
import { networkInterfaces } from 'node:os'
import { BlockList, isIPv4 } from 'node:net'
import { randomBytes, timingSafeEqual, createHash, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, renameSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const fields = {
  tasks: ['id','title','status','startAt','dueAt','createdAt','progress','tags'],
  events: ['id','title','taskId','startAt','endAt'],
  settings: ['timezone']
}
export function privateIP(ip) {
  if (!isIPv4(ip)) return false
  const [a,b] = ip.split('.').map(Number)
  return a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168)
}
export function interfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name,rows]) =>
    rows.filter(row => !row.internal && row.family==='IPv4' && privateIP(row.address) && row.cidr)
      .map(row=>({name,address:row.address,prefix:Number(row.cidr.split('/')[1])})))
}
export function chooseInterface(rows, selected) {
  if (selected) {
    const choice=rows.find(row=>row.address===selected)
    if (!choice) throw Error('此地址不属于当前 Mac 的私网接口')
    return choice
  }
  // BSD en* interfaces are built-in Wi-Fi, USB or Ethernet on macOS.
  const candidates=rows.filter(row=>/^en\d+$/.test(row.name))
  if (candidates.length===1) return candidates[0]
  throw Error(candidates.length?'有多个局域网地址，请选择与 iPhone 位于同一网络的接口':'请连接 Wi-Fi，或指定当前可用的私网接口')
}

export function identity(dir, ip, {rotate=false}={}) {
  // ip is restricted to the chosen interface by the CLI. Loopback is used by local QA only.
  if (!isIPv4(ip)) throw Error('IPv4 地址无效')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file = join(dir,'identity-'+ip+'.json')
  if (!rotate) {
    let existing
    try { existing = JSON.parse(readFileSync(file,'utf8')) } catch(error) { if(error.code!=='ENOENT') throw error }
    if (existing) {
      const cert = new X509Certificate(existing.cert)
      if (Date.parse(cert.validTo) > Date.now()+86400_000 && cert.checkIP(ip) && /^[A-Za-z0-9_-]{43}$/.test(existing.token)) return existing
    }
  }
  const scratch = mkdtempSync(join(dir,'.generate-'))
  try {
    const config = ['[req]','prompt=no','distinguished_name=dn','x509_extensions=extensions','[dn]','CN=Dayfold Local Widgets','[extensions]','basicConstraints=critical,CA:FALSE','keyUsage=critical,digitalSignature,keyEncipherment','extendedKeyUsage=serverAuth','subjectAltName=IP:'+ip].join('\n')
    writeFileSync(join(scratch,'config'),config,{mode:0o600})
    execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:3072','-sha256','-nodes','-days','365','-config','config','-keyout','key.pem','-out','cert.pem'],{cwd:scratch,stdio:'ignore'})
    const result={key:readFileSync(join(scratch,'key.pem'),'utf8'),cert:readFileSync(join(scratch,'cert.pem'),'utf8'),token:randomBytes(32).toString('base64url')}
    const next = join(scratch,'identity.json')
    writeFileSync(next,JSON.stringify(result),{flag:'wx',mode:0o600})
    renameSync(next,file)
    return result
  } finally { rmSync(scratch,{recursive:true,force:true}) }
}
export function pairingCode(identity,ip,port) {
  const pin=createHash('sha256').update(new X509Certificate(identity.cert).raw).digest('hex')
  return 'dayfold-pair://'+ip+':'+port+'#'+pin+'.'+identity.token
}

function subset(obj, names) {
  return Object.fromEntries(names.map(key=>[key,obj[key]]))
}
function send(res,status,value) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
  res.end(JSON.stringify(value))
}
export function createBridge({identity:pair,ip,prefix,load}) {
  const subnet = new BlockList()
  subnet.addSubnet(ip,prefix,'ipv4')
  let expected
  const bridge = createServer({minVersion:'TLSv1.2',requestTimeout:10000,headersTimeout:10000},async(req,res)=>{
    const peer = req.socket.remoteAddress ?? ''
    if ((!privateIP(peer) && !(ip==='127.0.0.1' && peer==='127.0.0.1')) || !subnet.check(peer,'ipv4')) return send(res,403,{error:'仅允许同一局域网'})
    if (req.method!=='GET') return send(res,405,{error:'只读接口'})
    const path = /^\/api\/v1\/(tasks|events|settings)$/.exec(req.url)?.[1]
    if (!path) return send(res,404,{error:'接口不存在'})
    const offered=createHash('sha256').update(req.headers.authorization ?? '').digest()
    if (!expected || !timingSafeEqual(expected,offered)) return send(res,401,{error:'请重新配对'})
    try {
      const data=await load(path)
      return send(res,200,path==='settings'?subset(data,fields.settings):data.map(row=>subset(row,fields[path])))
    } catch {return send(res,503,{error:'请在 Mac 打开个人日程助手'})}
  })
  bridge.configurePair = next => {
    bridge.setSecureContext({key:next.key,cert:next.cert,minVersion:'TLSv1.2'})
    expected = createHash('sha256').update('Bearer '+next.token).digest()
  }
  if (pair) bridge.configurePair(pair)
  return bridge
}
