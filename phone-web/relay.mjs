import { createServer, request } from 'node:http'
import { isIP } from 'node:net'

const maxBody = 256 * 1024
const unsafe = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const methods = new Set(['GET', 'HEAD', ...unsafe])
const security = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=86400',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
}

function loopback(value) {
  const ip = String(value).replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '')
  return (isIP(ip) === 4 && ip.split('.')[0] === '127') || ip === '::1' ||
    /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(ip)
}

function endpoint(value, publicEndpoint) {
  let url
  try { url = new URL(value) } catch { throw Error('入口地址无效') }
  if (
    url.protocol !== (publicEndpoint ? 'https:' : 'http:') ||
    url.username || url.password || url.search || url.hash ||
    url.pathname !== '/' || (value !== url.origin && value !== url.origin + '/') ||
    (url.port && Number(url.port) < 1)
  ) throw Error('请使用不含路径、参数或凭据的入口地址')
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (publicEndpoint) {
    if (host === 'localhost' || host.endsWith('.localhost') || loopback(host) ||
        host === '0.0.0.0' || host === '::')
      throw Error('公开入口不能使用本机回环地址')
  } else if (!loopback(host)) {
    throw Error('后端必须使用 HTTP 数字回环地址')
  }
  return url
}

function allowed(path, method) {
  const route = path.startsWith('/api/v1/') ? path.slice(7) : null
  if (route !== null) {
    if (/^\/(tasks|events)\/[A-Za-z0-9_-]{1,120}$/.test(route) &&
        ['GET', 'PATCH', 'DELETE'].includes(method) &&
        !['/tasks/reorder', '/events/batch', '/events/with-task'].includes(route))
      return true
    const routes = {
      GET: ['/session', '/health', '/tasks', '/events', '/settings', '/deadlines', '/logs', '/context', '/language', '/workspace', '/sync-status'],
      POST: ['/login', '/logout', '/tasks', '/events', '/events/with-task', '/events/batch', '/tasks/reorder', '/conflicts', '/language/parse', '/schedule/preview', '/schedule/apply', '/batch/delete', '/batch/reschedule'],
      PATCH: ['/settings'],
    }
    return routes[method]?.includes(route) ?? false
  }
  return ['GET', 'HEAD'].includes(method) && (path === '/' ||
    /^\/(?:assets\/)?[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|js|css|svg|png|jpe?g|webp|ico|webmanifest|woff2?|ttf)$/.test(path))
}

function safePath(raw) {
  if (typeof raw !== 'string' || raw.length > 8192 || !raw.startsWith('/') ||
      raw.startsWith('//') || /[\\#\x00-\x20\x7f]/.test(raw))
    return null
  const path = raw.split('?')[0]
  if (path.includes('%') || path.includes('//') ||
      path.split('/').some(part => part.startsWith('.')))
    return null
  const url = new URL(raw, 'http://127.0.0.1')
  if (url.pathname !== path) return null
  return { path, target: url.pathname + url.search }
}

function sessionHeader(raw) {
  const values = String(raw ?? '').split(';').map(part => part.trim())
    .filter(part => part.startsWith('planner_session='))
  if (values.length > 1) throw Error('重复会话 Cookie')
  return /^[A-Za-z0-9_-]{43}$/.test(values[0]?.slice(16) ?? '')
    ? values[0] : undefined
}

function secureCookie(raw) {
  const parts = raw.split(';').map(part => part.trim())
  const session = /^planner_session=([A-Za-z0-9_-]{43}|)$/.exec(parts[0])
  const age = parts.find(part => /^Max-Age=/i.test(part))?.slice(8)
  if (!session || !/^\d+$/.test(age ?? '')) return null
  const seconds = Number(age)
  if (seconds > 30 * 86400 || (!session[1] && seconds !== 0)) return null
  return `planner_session=${session[1]}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}; Secure`
}

// TLS terminates at the explicitly configured tunnel. This listener stays on loopback.
export function createWebRelay({ origin = null, backend = 'http://127.0.0.1:4173' } = {}) {
  const upstreamURL = endpoint(backend, false)
  let publicURL = origin === null ? null : endpoint(origin, true)
  let loginWindow = { until: 0, count: 0 }
  const server = createServer({ maxHeaderSize: 16 * 1024 }, async (req, res) => {
    for (const [name, value] of Object.entries(security)) res.setHeader(name, value)
    let upstream
    const fail = (status, message) => {
      if (res.headersSent || res.destroyed) return
      res.shouldKeepAlive = false
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error: message }))
      req.resume()
    }
    const timer = setTimeout(() => {
      upstream?.destroy()
      fail(upstream ? 504 : 408, '请求超时，请重试')
    }, 15_000)
    timer.unref()
    res.once('close', () => {
      clearTimeout(timer)
      if (!res.writableEnded) upstream?.destroy()
    })
    req.once('aborted', () => upstream?.destroy())
    try {
      if (!loopback(req.socket.remoteAddress)) return fail(403, '仅允许本机隧道连接')
      const active = publicURL
      if (!active) return fail(503, '手机网页入口尚未就绪')
      if (req.headers.host !== active.host) return fail(403, '入口地址不匹配')
      if (req.headers['x-forwarded-proto'] !== 'https')
        return fail(403, '请使用 HTTPS 入口')
      if (req.headers.origin !== undefined && req.headers.origin !== active.origin)
        return fail(403, '来自其他站点的请求已被拒绝')
      if (unsafe.has(req.method) && (req.headers.origin !== active.origin || req.headers['sec-fetch-site'] === 'cross-site'))
        return fail(403, '修改请求必须来自当前网页')
      if (req.headers.authorization !== undefined || req.headers['proxy-authorization'] !== undefined)
        return fail(403, '手机网页仅接受浏览器登录会话')
      if (!methods.has(req.method)) return fail(405, '请求方式无效')
      const parsed = safePath(req.url)
      if (!parsed) return fail(400, '请求路径无效')
      if (!allowed(parsed.path, req.method)) return fail(404, '接口不存在')
      if (req.headers['content-length'] && Number(req.headers['content-length']) > maxBody)
        return fail(413, '请求内容过大')
      if (!unsafe.has(req.method) && (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']))
        return fail(400, '读取请求不能携带内容')
      if (parsed.path === '/api/v1/login' && req.method === 'POST') {
        const now = Date.now()
        if (now >= loginWindow.until) loginWindow = { until: now + 60_000, count: 0 }
        if (loginWindow.count >= 12) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil((loginWindow.until - now) / 1000))))
          return fail(429, '登录尝试过于频繁，请稍后重试')
        }
        loginWindow.count++
      }
      const cookie = sessionHeader(req.headers.cookie)
      const chunks = []
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        if (length > maxBody) return fail(413, '请求内容过大')
        chunks.push(chunk)
      }
      if (req.aborted || res.destroyed || res.writableEnded) return
      if (publicURL !== active) return fail(503, '手机网页入口已变更，请重新打开')
      // Never reuse client forwarding, hop-by-hop, authentication or framing headers.
      const headers = { Host: upstreamURL.host, 'Content-Length': String(length) }
      for (const name of ['content-type', 'if-match', 'idempotency-key'])
        if (req.headers[name] !== undefined) headers[name] = req.headers[name]
      if (cookie) headers.Cookie = cookie
      if (req.headers.origin !== undefined) headers.Origin = upstreamURL.origin
      upstream = request({
        hostname: upstreamURL.hostname.replace(/^\[|\]$/g, ''),
        port: upstreamURL.port || 80,
        method: req.method,
        path: parsed.target,
        headers,
        timeout: 10_000,
      }, incoming => {
        if (res.destroyed || res.writableEnded) return incoming.destroy()
        if (incoming.statusCode >= 300 && incoming.statusCode < 400) {
          incoming.resume()
          return fail(502, '后端返回了不允许的跳转')
        }
        if (parsed.path === '/api/v1/login' && incoming.statusCode === 200)
          loginWindow = { until: 0, count: 0 }
        for (const name of ['content-type', 'cache-control', 'etag', 'last-modified', 'x-workspace-revision', 'x-workspace-updatedat'])
          if (incoming.headers[name] !== undefined) res.setHeader(name, incoming.headers[name])
        const cookies = (incoming.headers['set-cookie'] ?? []).map(secureCookie).filter(Boolean)
        if (cookies.length === 1) res.setHeader('Set-Cookie', cookies)
        res.writeHead(incoming.statusCode)
        incoming.on('error', () => res.destroy())
        incoming.pipe(res)
      })
      upstream.on('timeout', () => {
        fail(504, '本机服务响应超时')
        upstream.destroy()
      })
      upstream.on('error', () => fail(502, '本机日程服务暂不可用'))
      upstream.end(Buffer.concat(chunks, length))
    } catch {
      fail(400, '请求无效')
    }
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 15_000
  server.setOrigin = value => { publicURL = value === null ? null : endpoint(value, true) }
  return server
}
