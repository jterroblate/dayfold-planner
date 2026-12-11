import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, resolve, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const serverName = 'personal-planner'
const defaultApi = 'http://127.0.0.1:4173/api/v1'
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

export function buildConnector({ root = projectRoot, dataDir, apiUrl = defaultApi,
  nodePath = process.execPath, platform = process.platform } = {}) {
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
  const connector = buildConnector({ ...options,
    dataDir: options.dataDir || process.env.PLANNER_DATA_DIR,
    apiUrl: options.apiUrl || process.env.PLANNER_API_URL || defaultApi })
  const previous = config.mcpServers?.[serverName]
  const configChanged = JSON.stringify(canonical(previous)) !== JSON.stringify(canonical(connector))
  const newSkill = await readFile(new URL('./dayfold-planner/SKILL.md', import.meta.url))
  const skillChanged = !equal(oldSkill, newSkill)
  const conflict = (previous !== undefined && configChanged) || (oldSkill !== null && skillChanged)
  const summary = { applied: false, serverName, configFile, skillFile,
    configChanged, skillChanged, conflict, connector }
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
    else if (['--config-dir', '--data-dir', '--api-url'].includes(arg) && args[i + 1] && !args[i + 1].startsWith('--'))
      options[{ '--config-dir': 'configDir', '--data-dir': 'dataDir', '--api-url': 'apiUrl' }[arg]] = args[++i]
    else throw Error('未知或不完整的参数。使用 --help 查看用法。')
  }
  if (options.replace && !options.apply) throw Error('--replace 必须与 --apply 一起使用。')
  return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = cliOptions(process.argv.slice(2))
    if (options.help) console.log('node mcp/workbuddy/setup.mjs [--apply [--replace]] [--config-dir DIR] [--data-dir DIR] [--api-url LOOPBACK_API]\n默认仅预览；--apply 安装连接器和技能。已有不同内容需 --replace，原文件会备份。不会自动信任 MCP。')
    else console.log(JSON.stringify(await setupWorkBuddy(options), null, 2))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
