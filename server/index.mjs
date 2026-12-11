import { hasMacWidgetGrant } from '../desktop/widget/grant.mjs'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, resolve, extname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  defaultDataDir,
  hash,
  loadCredentials,
  matches,
  openStore,
  secret,
  transaction,
} from './db.mjs'
import { service, runMutation } from './service.mjs'
import { startMacNotifications, notificationPollSeconds } from '../planning/notify.mjs'
import { ApiError, record } from './validation.mjs'
import { createScriptableSync } from './scriptable-sync.mjs'
import { workspaceSnapshot, workspaceVersion } from './workspace.mjs'
import { syncStatus } from './sync-state.mjs'
import { normalizeCapture } from '../planning/capture.mjs'
import { normalizePublicOrigin } from '../deployment/origin.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const localNames = new Set(['localhost', '127.0.0.1', '[::1]'])
const unauthorized = () =>
  new ApiError(401, 'UNAUTHORIZED', '请先登录，或提供有效的访问令牌')
const deny = (msg) => new ApiError(403, 'FORBIDDEN', msg)
const sessionDuration = 30 * 86400
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

function validateOrigin(req, publicOrigin) {
  const host = req.headers.host
  if (!host || /[\s/@\\?#]/.test(host)) throw deny('请求地址无效')
  const external = publicOrigin && host === publicOrigin.host
  const url = new URL(
    (external ? publicOrigin.protocol : 'http:') + '//' + host,
  )
  const remoteHost = url.hostname.replace(/^\[|\]$/g, '')
  if (
    !external &&
    !localNames.has(url.hostname) &&
    !(
      isIP(remoteHost) &&
      remoteHost === req.socket.localAddress?.replace(/^::ffff:/, '')
    )
  )
    throw deny('服务未启用此站点地址')
  if (req.headers.origin && req.headers.origin !== url.origin)
    throw deny('来自其他站点的请求已被拒绝')
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET')
    throw deny('来自其他站点的修改已被拒绝')
  return url
}
async function input(req) {
  if (['GET', 'HEAD', 'DELETE'].includes(req.method)) return {}
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 256 * 1024)
      throw new ApiError(413, 'TOO_LARGE', '请求内容过大')
    chunks.push(chunk)
  }
  if (!length) return {}
  if (
    (req.headers['content-type'] ?? '').split(';')[0].trim() !==
    'application/json'
  )
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用 application/json')
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'JSON 格式无效')
  }
  return record(value)
}
function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(data))
}
function cookie(value, age, isHttps) {
  return (
    'planner_session=' +
    value +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    age +
    (isHttps ? '; Secure' : '')
  )
}
function createSession(db, res, secure) {
  const value = secret()
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
  db.prepare('INSERT INTO sessions VALUES (?,?)').run(
    hash(value),
    Date.now() + sessionDuration * 1000,
  )
  res.setHeader('Set-Cookie', cookie(value, sessionDuration, secure))
}

async function staticFile(req, res, path, dir) {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '请求方式无效')
  let decoded
  try {
    decoded = decodeURIComponent(path)
  } catch {
    throw new ApiError(400, 'INVALID_PATH', '路径无效')
  }
  if (
    decoded.split('/').some((piece) => piece.startsWith('.')) ||
    decoded.includes('\0')
  )
    throw new ApiError(404, 'NOT_FOUND', '文件不存在')
  const base = resolve(dir)
  let file = resolve(base, '.' + decoded)
  if (file !== base && !file.startsWith(base + sep)) throw deny('路径无效')
  if (file === base || !extname(file)) file = resolve(base, 'index.html')
  try {
    const [actualDir, actualFile] = await Promise.all([
      realpath(base),
      realpath(file),
    ])
    if (
      !actualFile.startsWith(actualDir + sep) ||
      !(await stat(actualFile)).isFile()
    )
      throw new Error('missing')
    const data = await readFile(actualFile)
    const type = extname(actualFile)
    res.writeHead(200, {
      'Content-Type': mime[type] ?? 'application/octet-stream',
      'Cache-Control': decoded.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    throw new ApiError(
      404,
      'NOT_FOUND',
      '页面尚未构建或文件不存在。请运行 npm run build。',
    )
  }
}

export function createApp({
  dataDir = defaultDataDir,
  credentials,
  distDir = resolve(root, 'dist'),
  publicOrigin = process.env.PLANNER_PUBLIC_ORIGIN,
  widgetSync,
} = {}) {
  const external = publicOrigin ? new URL(normalizePublicOrigin(publicOrigin)) : null
  const keys = credentials ?? loadCredentials(dataDir)
  const db = openStore(dataDir)
  const api = service(db, keys.token)
  const attempts = new Map()
  let notificationState = 'starting'

  const server = createServer(async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      )
      const origin = validateOrigin(req, external)
      const url = new URL(req.url, origin)
      const path = url.pathname
      if (path === '/healthz' || path === '/api/v1/health')
        return send(res, 200, { ok: true })
      const secure = origin.protocol === 'https:'
      if (path === '/open' && req.method === 'GET') {
        const ticket = url.searchParams.get('ticket') ?? ''
        if (
          !localNames.has(origin.hostname) ||
          !ticket ||
          !db
            .prepare('DELETE FROM tickets WHERE hash=? AND expires>?')
            .run(hash(ticket), Date.now()).changes
        )
          throw new ApiError(
            401,
            'EXPIRED_TICKET',
            '本机登录链接已失效，请重新运行打开命令',
          )
        createSession(db, res, secure)
        res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' })
        return res.end()
      }
      if (path !== '/mcp' && !path.startsWith('/api/'))
        return await staticFile(req, res, path, distDir)

      const bearer = /^Bearer (\S+)$/i.exec(
        req.headers.authorization ?? '',
      )?.[1]
      const isAgent = !!bearer && matches(bearer, keys.token)
      const isMacWidget = hasMacWidgetGrant(dataDir, bearer, req, origin)
      const isWidget = isMacWidget || (!!bearer && !!keys.widgetToken && matches(bearer, keys.widgetToken))
      const session = /(?:^|;\s*)planner_session=([^;]+)/.exec(
        req.headers.cookie ?? '',
      )?.[1]
      const browser =
        !bearer &&
        !!session &&
        !!db
          .prepare('SELECT 1 FROM sessions WHERE hash=? AND expires>?')
          .get(hash(session), Date.now())
      const authenticated = isAgent || isWidget || browser
      if (path === '/mcp') {
        if (!isAgent) throw unauthorized()
        const { handleMcpHttp } = await import('../mcp/http.mjs')
        const address = server.address()
        const localHost =
          address.address === '0.0.0.0'
            ? '127.0.0.1'
            : address.address === '::'
              ? '[::1]'
              : isIP(address.address) === 6
                ? '[' + address.address + ']'
                : address.address
        return await handleMcpHttp(req, res, {
          apiBaseUrl: 'http://' + localHost + ':' + address.port + '/api/v1',
          token: bearer,
        })
      }
      if (!path.startsWith('/api/v1/'))
        throw new ApiError(404, 'NOT_FOUND', '接口不存在')
      const route = path.slice('/api/v1'.length)
      if (route === '/session' && req.method === 'GET')
        return send(res, 200, { authenticated })
      if (route === '/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress
        const previous = attempts.get(ip)
        if (previous?.count >= 12 && previous.until > Date.now())
          throw new ApiError(429, 'RATE_LIMIT', '尝试过于频繁，请稍后重试')
        const body = await input(req)
        if (!matches(body.password, keys.password)) {
          for (const [addr, record] of attempts)
            if (record.until <= Date.now()) attempts.delete(addr)
          const current = attempts.get(ip) ?? {
            count: 0,
            until: Date.now() + 60_000,
          }
          attempts.set(ip, { ...current, count: current.count + 1 })
          throw new ApiError(401, 'INVALID_PASSWORD', '登录口令不正确')
        }
        attempts.delete(ip)
        createSession(db, res, secure)
        return send(res, 200, { authenticated: true })
      }
      if (!authenticated) throw unauthorized()
      if (isMacWidget && route === '/settings' && req.method === 'GET') {
        const settings = api.getSettings()
        try {
          const choice = JSON.parse(await readFile(resolve(dataDir, 'mac-widget-day.json'), 'utf8'))
          if (/^\d{4}-\d{2}-\d{2}$/.test(choice?.day) && Number.isFinite(choice.selectedAt))
            settings.widgetDay = { day: choice.day, selectedAt: choice.selectedAt }
        } catch (error) {
          if (error.code !== 'ENOENT') console.warn('无法读取小组件的日期偏好')
        }
        return send(res, 200, settings)
      }
      if (route === '/logout' && req.method === 'POST' && browser) {
        db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(session))
        res.setHeader('Set-Cookie', cookie('', 0, secure))
        return send(res, 200, { authenticated: false })
      }
      if (
        isWidget &&
        !(
          req.method === 'GET' &&
          ['/events', '/tasks', '/settings', '/deadlines', '/workspace'].includes(route)
        )
      )
        throw deny('此令牌仅能读取任务、日程和设置')
      let actor = browser ? 'web' : 'agent'
      const client = req.headers['x-planner-client']
      if (
        isAgent &&
        typeof client === 'string' &&
        /^[A-Za-z0-9._:-]{1,80}$/.test(client)
      )
        actor += ':' + client
      const body = await input(req)
      if (route === '/capture/resolve' && req.method === 'POST')
        return send(res, 200, normalizeCapture(body, {
          timezone: api.getSettings().timezone,
          receivedAt: new Date().toISOString(),
        }))
      if (req.method === 'GET' && route === '/workspace')
        return send(res, 200, workspaceSnapshot(db, api))
      if (req.method === 'GET' && route === '/sync-status')
        return send(res, 200, syncStatus(dataDir, workspaceVersion(db)))
      if (route === '/context' && req.method === 'GET') {
        const version = workspaceVersion(db)
        return send(res, 200, {
          ...api.getSettings(), ...version, sync: syncStatus(dataDir, version), now: new Date().toISOString(),
          notifications: {
            enabled: notificationState === 'running',
            state: notificationState,
            channel: process.platform === 'darwin' ? 'macos_notification_center' : null,
            pollIntervalSeconds: notificationPollSeconds,
            requiresRunningService: true,
            systemPermission: 'unverified',
            deliveryReceiptAvailable: false,
          },
        })
      }
      if (route === '/language' && req.method === 'GET') {
        const { languageAvailable } = await import('../planning/language.mjs')
        return send(res, 200, { available: languageAvailable() })
      }
      if (route === '/language/parse' && req.method === 'POST') {
        const { parseLanguage } = await import('../planning/language.mjs')
        return send(
          res,
          200,
          await parseLanguage(body.text, api.getSettings().timezone),
        )
      }
      if (req.method === 'POST' && route === '/schedule/preview') {
        return send(res, 200, transaction(db, () => api.previewSchedule(body, actor)))
      }
      const method = req.method,
        ifMatch = req.headers['if-match']
      const execute = () =>
        api.dispatch(method, route, url.searchParams, body, actor, ifMatch)
      const batchPreview =
        method === 'POST' &&
        ['/batch/delete', '/batch/reschedule'].includes(route) &&
        body.confirmed === false
      let result
      if (method === 'GET' || route === '/conflicts') result = execute()
      else if (batchPreview) result = transaction(db, execute)
      else
        result = runMutation(
          db,
          {
            method,
            path: route,
            body,
            actor,
            key: req.headers['idempotency-key'],
            ifMatch,
          },
          execute,
        )
      if (result?.version) res.setHeader('ETag', '"' + result.version + '"')
      const committedMutation = method !== 'GET' && !batchPreview && route !== '/conflicts'
      if (committedMutation) {
        const version = workspaceVersion(db)
        res.setHeader('X-Workspace-Revision', String(version.revision))
        res.setHeader('X-Workspace-UpdatedAt', version.updatedAt)
      }
      send(
        res,
        method === 'POST' &&
          ['/tasks', '/events', '/events/batch', '/schedule/apply'].includes(
            route,
          )
          ? 201
          : 200,
        result,
      )
      if (committedMutation)
        scriptableSync.schedule()
    } catch (error) {
      if (res.headersSent) return res.destroy()
      const clientError =
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status < 500
      const serviceError =
        [502, 503, 504].includes(error.status) && typeof error.code === 'string'
      if (!clientError && !serviceError)
        console.error('Planner request failed:', error.message)
      if (error.status === 401)
        res.setHeader('WWW-Authenticate', 'Bearer realm="planner"')
      send(
        res,
        clientError || serviceError ? error.status : 500,
        clientError || serviceError
          ? { error: error.message, code: error.code, details: error.details }
          : { error: '服务暂时无法处理请求', code: 'INTERNAL_ERROR' },
      )
    }
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 15_000
  const scriptableSync = createScriptableSync({
    dataDir,
    getPort: () => server.address()?.port,
    ...(widgetSync ? { sync: widgetSync } : {}),
  })
  let stopNotifications
  server.once('listening', () => {
    if (process.env.PLANNER_NOTIFICATIONS === 'off') {
      notificationState = 'disabled'
      return
    }
    if (process.platform !== 'darwin') {
      notificationState = 'unsupported_platform'
      return
    }
    try {
      stopNotifications = startMacNotifications(db, dataDir)
      notificationState = 'running'
    } catch (error) {
      notificationState = 'startup_failed'
      console.error('无法启动本机提醒：' + error.message)
    }
  })
  server.on('close', () => {
    scriptableSync.stop()
    stopNotifications?.()
    db.close()
  })
  return server
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const port = Number(process.env.PORT ?? 4173)
  const host = process.env.HOST ?? '127.0.0.1'
  const server = createApp()
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? '端口已被占用，请修改 PORT 或打开正在运行的实例。'
        : error.message,
    )
    process.exitCode = 1
  })
  server.listen(port, host, () =>
    console.log(
      '个人日程助手已启动 http://' +
        host +
        ':' +
        server.address().port +
        '\n本机登录：node server/open.mjs',
    ),
  )
  // Let admitted requests finish and acknowledge committed writes before closing SQLite.
  let draining = false
  let parentMonitor
  function shutdown() {
    if (draining) return
    draining = true
    clearInterval(parentMonitor)
    const deadline = setTimeout(() => server.closeAllConnections(), 30_000)
    deadline.unref()
    server.close(() => clearTimeout(deadline))
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown)
  const expectedParent = Number(process.env.PLANNER_PARENT_PID)
  if (Number.isSafeInteger(expectedParent) && expectedParent > 1) {
    if (process.ppid !== expectedParent) {
      shutdown()
    } else {
      parentMonitor = setInterval(() => {
        // Node can cache ppid. A zero signal checks the original launcher without changing it.
        try {
          process.kill(expectedParent, 0)
        } catch (error) {
          if (error.code === 'ESRCH') shutdown()
        }
      }, 1000)
      parentMonitor.unref()
    }
  }
}
