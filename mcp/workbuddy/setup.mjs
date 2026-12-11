import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, resolve, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const serverName = 'personal-planner'
const defaultApi = 'http://127.0.0.1:4173/api/v1'
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]'])
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : plain(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value

export function localApiUrl(value = defaultApi) {
  let url
  try { url = new URL(value) } catch { throw Error('服务地址格式无效。') }
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash ||
      !['/api/v1', '/api/v1/'].includes(url.pathname))
    throw Error('本安装器仅连接本机回环服务的 /api/v1；远程服务请使用 HTTPS MCP 配置模板。')
  url.pathname = '/api/v1'
  return url.toString()
}

export function remoteApiUrl(value) {
  let url
  const text = typeof value === 'string' ? value.trim() : ''
  try { url = new URL(text) } catch { throw Error('远程服务地址格式无效。') }
  const rawPath = /^https:\/\/[^/]+(\/.*)$/i.exec(text)?.[1]
  if (url.protocol !== 'https:' || loopback.has(url.hostname) ||
      url.username || url.password || /[\u0000-\u0020\u007f?#]/.test(text) ||
      !['/api/v1', '/api/v1/'].includes(rawPath) ||
      !['/api/v1', '/api/v1/'].includes(url.pathname))
    throw Error('远程服务须使用独立 HTTPS 地址的 /api/v1；不接受凭据、查询、片段或轻量发布子路径。')
  url.pathname = '/api/v1'
  return url.toString()
}

function agentToken(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 4096 ||
      /[^\x21-\x7e]/.test(value.trim()))
    throw Error('需要有效的 Agent 令牌；请使用私有令牌文件或 PLANNER_TOKEN，不使用网页登录口令。')
  return value.trim()
}

export function buildRemoteConnector({ apiUrl, token } = {}) {
  const url = new URL(remoteApiUrl(apiUrl))
  return {
    type: 'streamableHttp',
    url: url.origin + '/mcp',
    headers: { Authorization: 'Bearer ' + agentToken(token), 'X-Planner-Client': 'WorkBuddy' },
    timeout: 30000,
  }
}

function remoteAddress(apiUrl) {
  let url
  try { url = new URL(apiUrl) } catch { throw Error('服务地址格式无效。') }
  return !loopback.has(url.hostname)
}

export function buildConnector({ root = projectRoot, dataDir, apiUrl = defaultApi,
  nodePath = process.execPath, platform = process.platform, token } = {}) {
  if (remoteAddress(apiUrl)) return buildRemoteConnector({ apiUrl, token })
  const path = platform === 'win32' ? win32 : { resolve, join, isAbsolute }
  const absoluteRoot = path.resolve(root)
  if (!path.isAbsolute(nodePath)) throw Error('Node 命令必须为绝对路径。')
  return {
    command: nodePath,
    args: [path.join(absoluteRoot, 'mcp', 'workbuddy', 'stdio.mjs')],
    env: {
      PLANNER_DATA_DIR: path.resolve(dataDir || path.join(absoluteRoot, '.planner')),
      PLANNER_API_URL: localApiUrl(apiUrl),
      PLANNER_CLIENT_NAME: 'WorkBuddy',
    },
  }
}

async function info(path) {
  try { return await lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function safePath(path, kind, allowMissing = true) {
  const absolute = resolve(path)
  let current = parse(absolute).root
  const pieces = absolute.slice(current.length).split(/[\\/]/).filter(Boolean)
  for (const [index, piece] of pieces.entries()) {
    current = join(current, piece)
    const entry = await info(current)
    if (!entry) {
      if (!allowMissing) throw Error('需要的安装文件不存在。')
      continue
    }
    if (entry.isSymbolicLink()) throw Error('安装路径包含符号链接，请改用实际目录。')
    if (index < pieces.length - 1 || kind === 'directory') {
      if (!entry.isDirectory()) throw Error('安装目录被非目录文件占用。')
    } else if (!entry.isFile() || entry.nlink > 1) throw Error('安装位置必须是未链接的普通文件。')
  }
}
async function bytes(path) {
  await safePath(path, 'file')
  const entry = await info(path)
  if (!entry) return null
  if (entry.size > 2 * 1024 * 1024) throw Error('配置文件过大，未执行写入。')
  return readFile(path)
}
const equal = (a, b) => a === null ? b === null : b !== null && a.equals(b)

async function remoteToken(file) {
  if (!file) return agentToken(process.env.PLANNER_TOKEN)
  try {
    const path = resolve(file)
    await safePath(path, 'file', false)
    const entry = await info(path)
    if (!entry || entry.size > 64 * 1024 ||
        (process.platform !== 'win32' && (entry.mode & 0o077))) throw Error()
    const text = (await readFile(path, 'utf8')).trim()
    if (text.startsWith('{') || text.startsWith('[') || text.startsWith('"')) {
      const value = JSON.parse(text)
      if (!plain(value)) throw Error()
      // Never fall back to password or widgetToken, even in a credentials file.
      return agentToken(value.token)
    }
    return agentToken(text)
  } catch {
    throw Error('无法读取私有 Agent 令牌文件；仅接受 token 字段的 JSON 或原始令牌，POSIX 权限须为 600／400。不得使用网页登录口令。')
  }
}

function publicConnector(connector) {
  return connector.type === 'streamableHttp'
    ? { ...connector, headers: { ...connector.headers, Authorization: 'Bearer [redacted]' } }
    : connector
}

export async function setupWorkBuddy(options = {}) {
  const configDir = resolve(options.configDir || process.env.WORKBUDDY_CONFIG_DIR?.trim() ||
    process.env.CODEBUDDY_CONFIG_DIR?.trim() || join(homedir(), '.workbuddy'))
  const configFile = join(configDir, 'mcp.json')
  const skillDir = join(configDir, 'skills', 'dayfold-planner')
  const skillFile = join(skillDir, 'SKILL.md')
  await safePath(configDir, 'directory')
  await safePath(skillDir, 'directory')
  const oldConfig = await bytes(configFile), oldSkill = await bytes(skillFile)
  let config = {}
  try { if (oldConfig) config = JSON.parse(oldConfig.toString('utf8')) }
  catch { throw Error('现有 mcp.json 不是有效 JSON，未覆盖任何配置。') }
  if (!plain(config) || (config.mcpServers !== undefined && !plain(config.mcpServers)))
    throw Error('现有 MCP 配置结构无效，未覆盖任何配置。')
  const apiUrl = options.apiUrl !== undefined ? options.apiUrl
    : process.env.PLANNER_API_URL?.trim() || defaultApi
  const remote = remoteAddress(apiUrl)
  // Reject unsupported public URLs before reading a token or writing any files.
  if (remote) remoteApiUrl(apiUrl)
  else if (options.tokenFile) throw Error('--token-file 仅用于远程 HTTPS 服务；本机安装沿用自己的数据目录。')
  const connector = buildConnector({ ...options,
    dataDir: options.dataDir || process.env.PLANNER_DATA_DIR,
    apiUrl, ...(remote ? { token: await remoteToken(options.tokenFile) } : {}) })
  const previous = config.mcpServers?.[serverName]
  const configChanged = JSON.stringify(canonical(previous)) !== JSON.stringify(canonical(connector))
  const newSkill = await readFile(new URL('./dayfold-planner/SKILL.md', import.meta.url))
  const skillChanged = !equal(oldSkill, newSkill)
  const conflict = (previous !== undefined && configChanged) || (oldSkill !== null && skillChanged)
  const summary = { applied: false, serverName, configFile, skillFile,
    configChanged, skillChanged, conflict, mode: remote ? 'remote' : 'local',
    ...(remote ? { tokenSource: options.tokenFile ? 'private_file' : 'environment' } : {}),
    connector: publicConnector(connector) }
  // Show only the new entry. Other connectors may contain private credentials.
  if (!options.apply) return summary
  if (conflict && !options.replace)
    throw Error('已有不同的 personal-planner 或日程技能。先检查预览，确认后使用 --apply --replace；其他连接器不受影响。')
  if (!configChanged && !skillChanged) return { ...summary, applied: true }

  await mkdir(configDir, { recursive: true, mode: 0o700 })
  await safePath(configDir, 'directory', false)
  await mkdir(skillDir, { recursive: true, mode: 0o700 })
  await safePath(skillDir, 'directory', false)
  const next = Buffer.from(JSON.stringify({ ...config,
    mcpServers: { ...config.mcpServers, [serverName]: connector } }, null, 2) + '\n')
  const id = randomUUID()
  const stagedConfig = join(configDir, '.dayfold-' + id + '.json.tmp')
  const stagedSkill = join(skillDir, '.dayfold-' + id + '.skill.tmp')
  let backupDirectory = null
  try {
    if (configChanged) await writeFile(stagedConfig, next, { flag: 'wx', mode: 0o600 })
    if (skillChanged) await writeFile(stagedSkill, newSkill, { flag: 'wx', mode: 0o600 })
    if (!equal(await bytes(configFile), oldConfig) || !equal(await bytes(skillFile), oldSkill))
      throw Error('安装期间配置发生变化，未覆盖；请关闭配置编辑器后重试。')
    if ((configChanged && oldConfig) || (skillChanged && oldSkill)) {
      const backups = join(configDir, 'dayfold-backups')
      await safePath(backups, 'directory')
      await mkdir(backups, { recursive: true, mode: 0o700 })
      backupDirectory = join(backups, id)
      await mkdir(backupDirectory, { mode: 0o700 })
      if (configChanged && oldConfig)
        await writeFile(join(backupDirectory, 'mcp.json'), oldConfig, { flag: 'wx', mode: 0o600 })
      if (skillChanged && oldSkill)
        await writeFile(join(backupDirectory, 'SKILL.md'), oldSkill, { flag: 'wx', mode: 0o600 })
    }
    await safePath(configFile, 'file')
    await safePath(skillFile, 'file')
    if (configChanged) await rename(stagedConfig, configFile)
    if (skillChanged) await rename(stagedSkill, skillFile)
  } finally {
    await Promise.all([rm(stagedConfig, { force: true }), rm(stagedSkill, { force: true })])
  }
  return { ...summary, applied: true, backupDirectory }
}

function cliOptions(args) {
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--apply') options.apply = true
    else if (arg === '--replace') options.replace = true
    else if (arg === '--help') options.help = true
    else if (['--config-dir', '--data-dir', '--api-url', '--token-file'].includes(arg) && args[i + 1] && !args[i + 1].startsWith('--'))
      options[{ '--config-dir': 'configDir', '--data-dir': 'dataDir', '--api-url': 'apiUrl', '--token-file': 'tokenFile' }[arg]] = args[++i]
    else throw Error('未知或不完整的参数。使用 --help 查看用法。')
  }
  if (options.replace && !options.apply) throw Error('--replace 必须与 --apply 一起使用。')
  return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = cliOptions(process.argv.slice(2))
    if (options.help) console.log('node mcp/workbuddy/setup.mjs [--apply [--replace]] [--config-dir DIR] [--data-dir DIR] [--api-url API_URL] [--token-file PRIVATE_FILE]\n默认仅预览；--apply 安装连接器和技能。远程 API_URL 必须是 HTTPS /api/v1，令牌从私有文件的 token 字段／原始令牌或 PLANNER_TOKEN 读取，输出脱敏。可用 PLANNER_API_URL 选择服务；远程模式不创建本机数据库。已有不同内容需 --replace，原文件会备份。不会自动信任 MCP。')
    else console.log(JSON.stringify(await setupWorkBuddy(options), null, 2))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
