// Read-only business verification. Login creates a temporary session, then logs out.
import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { normalizePublicOrigin } from '../deployment/origin.mjs'

function plannerCookies(headers) {
  const values = headers.getSetCookie?.() || [headers.get('set-cookie') || '']
  return values.flatMap(value => value.split(/,(?=\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+=)/))
    .map(value => value.trim()).filter(value => /^planner_session=[^;,\s]+(?:;|$)/.test(value))
    .map(value => ({ value: value.split(';')[0], attributes: new Set(value.split(';').slice(1).map(attribute => attribute.trim().toLowerCase())) }))
}

function validateKeys(value) {
  const fields = ['password', 'token', 'widgetToken']
  if (!value || typeof value !== 'object' || fields.some(key =>
    typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 4096 || /[\r\n\u0000]/.test(value[key])))
    throw Error('需要含 password、token、widgetToken 的私有凭据 JSON。')
  if (new Set(fields.map(key => value[key])).size !== 3)
    throw Error('三种凭据必须相互不同。')
  return Object.fromEntries(fields.map(key => [key, value[key]]))
}

export async function readDeploymentCredentials(file) {
  try {
    const path = resolve(file), entry = await lstat(path)
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || entry.size > 16384 ||
        (process.platform !== 'win32' && ((entry.mode & 0o077) || (process.getuid && entry.uid !== process.getuid()))))
      throw Error('unsafe')
    return validateKeys(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    throw Error('无法读取安全的私有凭据文件；请检查 JSON、文件权限与本人所有权。未输出文件内容。')
  }
}

export async function verifyDeployment({ url, credentials, fetchImpl = fetch }) {
  const origin = normalizePublicOrigin(url)
  const keys = validateKeys(credentials)
  const checks = []
  let cookie, client
  const require = (condition, name) => {
    checks.push({ name, passed: Boolean(condition) })
    if (!condition) throw Error('check_failed')
  }
  // Keep credentials on the chosen origin, including SDK transport requests.
  const guardedFetch = (input, init = {}) => {
    const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (target.origin !== origin) throw Error('origin_changed')
    return fetchImpl(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) })
  }
  const request = async (path, { method = 'GET', token, session, body } = {}) => {
    const response = await guardedFetch(origin + path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(session ? { Cookie: session } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    let data
    try { data = await response.json() } catch { data = null }
    return { response, data }
  }
  try {
    const health = await request('/healthz')
    require(health.response.status === 200 && health.data?.ok === true, 'backend_health')
    const session = await request('/api/v1/session')
    require(session.response.status === 200 && session.data?.authenticated === false, 'anonymous_session')
    for (const path of ['/tasks', '/events', '/deadlines', '/workspace', '/settings', '/context', '/sync-status']) {
      const result = await request('/api/v1' + path)
      require(result.response.status === 401 && result.data?.code === 'UNAUTHORIZED', 'anonymous_denied:' + path)
    }
    const mcpAnon = await request('/mcp', { method: 'POST', body: {} })
    require(mcpAnon.response.status === 401 && mcpAnon.data?.code === 'UNAUTHORIZED', 'anonymous_mcp_denied')
    const apiAnonPost = await request('/api/v1/capture/resolve', { method: 'POST', body: {} })
    require(apiAnonPost.response.status === 401 && apiAnonPost.data?.code === 'UNAUTHORIZED', 'anonymous_post_denied')
    const passwordAsToken = await request('/mcp', { method: 'POST', token: keys.password, body: {} })
    require(passwordAsToken.response.status === 401, 'password_is_not_agent_token')
    // Same shared POST permission guard, but a read-only resolver avoids a
    // business mutation path even if someone swaps the two credential roles.
    const widgetPost = await request('/api/v1/capture/resolve', { method: 'POST', token: keys.widgetToken, body: {} })
    require(widgetPost.response.status === 403, 'widget_restricted_to_reads')
    let wrongPassword
    do { wrongPassword = randomUUID() } while (wrongPassword === keys.password)
    const wrongLogin = await request('/api/v1/login', { method: 'POST', body: { password: wrongPassword } })
    // A faulty passwordless login may issue a session; clean it up before failing.
    const wrongCookies = plannerCookies(wrongLogin.response.headers)
    cookie = wrongCookies[0]?.value
    require(wrongLogin.response.status === 401 && wrongLogin.data?.code === 'INVALID_PASSWORD' && wrongCookies.length === 0, 'wrong_password_denied')
    const login = await request('/api/v1/login', { method: 'POST', body: { password: keys.password } })
    const sessionCookies = plannerCookies(login.response.headers)
    cookie = sessionCookies[0]?.value
    require(login.response.status === 200 && login.data?.authenticated === true, 'password_login')
    require(sessionCookies.length === 1 && ['secure', 'httponly', 'samesite=strict'].every(attribute =>
      sessionCookies[0].attributes.has(attribute)), 'secure_session_cookie')
    const web = await request('/api/v1/settings', { session: cookie })
    require(web.response.status === 200 && typeof web.data?.timezone === 'string', 'authenticated_web_read')
    const widget = await request('/api/v1/workspace', { token: keys.widgetToken })
    require(widget.response.status === 200 && Number.isSafeInteger(widget.data?.revision), 'widget_read')
    client = new Client({ name: 'dayfold-deployment-verifier', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
      fetch: guardedFetch,
      requestInit: { headers: { Authorization: 'Bearer ' + keys.token }, redirect: 'error' },
      reconnectionOptions: { maxRetries: 0 },
    }))
    const { tools } = await client.listTools()
    require(['get_context', 'create_task', 'create_event', 'update_event', 'resolve_capture'].every(name =>
      tools.some(tool => tool.name === name)), 'mcp_tools_discovered')
    const result = await client.callTool({ name: 'get_context', arguments: {} })
    let context
    try { context = JSON.parse(result.content?.[0]?.text) } catch {}
    require(!result.isError && context?.timezone === web.data.timezone, 'mcp_context_matches_web')
  } catch {
    if (!checks.some(check => !check.passed)) checks.push({ name: 'connection_or_protocol', passed: false })
  } finally {
    try { await client?.close() } catch {}
    if (cookie) {
      try {
        const logout = await request('/api/v1/logout', { method: 'POST', session: cookie, body: {} })
        require(logout.response.status === 200 && logout.data?.authenticated === false, 'temporary_session_closed')
      } catch {
        if (!checks.some(check => check.name === 'temporary_session_closed'))
          checks.push({ name: 'temporary_session_closed', passed: false })
      }
    }
  }
  return {
    passed: checks.length > 0 && checks.every(check => check.passed), checks,
    businessDataChanged: false,
    notVerified: ['persistence_after_redeploy', 'owner_device_browser', 'workbuddy_model_chat', 'iphone_widget'],
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = {}, args = process.argv.slice(2)
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--help') options.help = true
      else if (['--url', '--credentials-file'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('--'))
        options[args[i] === '--url' ? 'url' : 'file'] = args[++i]
      else throw Error('参数无效。')
    }
    if (options.help) console.log('npm run verify:deployment -- --url HTTPS_ROOT_ORIGIN --credentials-file PRIVATE_JSON\n不创建或修改日程；会登录并退出临时会话。只输出检查项，不输出凭据或日程。持久化需另行重启验证。')
    else {
      if (!options.url || !options.file) throw Error('需要 --url 和 --credentials-file。')
      const report = await verifyDeployment({ url: options.url, credentials: await readDeploymentCredentials(options.file) })
      console.log(JSON.stringify(report, null, 2))
      if (!report.passed) process.exitCode = 1
    }
  } catch {
    console.error('部署验收未完成。请检查 HTTPS 根地址、私有凭据文件、权限和后端能力；未输出敏感内容。')
    process.exitCode = 1
  }
}
