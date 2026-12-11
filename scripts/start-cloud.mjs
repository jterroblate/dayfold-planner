#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { normalizePublicOrigin } from '../deployment/origin.mjs'

const entry = fileURLToPath(new URL('../server/index.mjs', import.meta.url))
const failure = message => new Error(message)

// This validates configuration, not the provider's durability guarantee.
// The provider must mount one local-filesystem persistent disk at this root.
export function cloudEnvironment(env = process.env) {
  if (env.PLANNER_PUBLIC_ORIGIN !== undefined && typeof env.PLANNER_PUBLIC_ORIGIN !== 'string')
    throw failure('公开地址必须是完整的 HTTPS 根地址。')
  const explicit = env.PLANNER_PUBLIC_ORIGIN?.trim()
  const origin = normalizePublicOrigin(explicit || env.RENDER_EXTERNAL_URL)
  const root = env.PLANNER_PERSISTENT_ROOT
  if (typeof root !== 'string' || !root.trim() || !isAbsolute(root) ||
      root.includes('\0') || root !== root.trim() || resolve(root) === '/')
    throw failure('请明确设置本实例的绝对持久盘根目录 PLANNER_PERSISTENT_ROOT；不会使用临时目录代替。')
  const persistentRoot = resolve(root)
  const dataDir = join(persistentRoot, 'data')
  if (env.PLANNER_DATA_DIR && resolve(env.PLANNER_DATA_DIR) !== dataDir)
    throw failure('PLANNER_DATA_DIR 必须是持久盘根目录内的 data 子目录；已有数据请先核对部署配置。')
  const port = String(env.PORT ?? '4173').trim()
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw failure('PORT 必须是 1 至 65535 的整数。')
  if (env.PLANNER_INSTANCE_COUNT !== undefined && String(env.PLANNER_INSTANCE_COUNT) !== '1')
    throw failure('SQLite 云部署只能运行一个服务实例。')
  const configured = {
    ...env,
    NODE_ENV: 'production',
    HOST: '0.0.0.0',
    PORT: port,
    PLANNER_PUBLIC_ORIGIN: origin,
    PLANNER_PERSISTENT_ROOT: persistentRoot,
    PLANNER_DATA_DIR: dataDir,
    PLANNER_INSTANCE_COUNT: '1',
    PLANNER_NOTIFICATIONS: 'off',
  }
  if (env.PLANNER_TIMEZONE !== undefined) {
    const timezone = typeof env.PLANNER_TIMEZONE === 'string' ? env.PLANNER_TIMEZONE.trim() : ''
    try {
      if (!timezone || /^[+-]/.test(timezone)) throw failure('invalid')
      new Intl.DateTimeFormat('en', { timeZone: timezone }).format()
    } catch {
      throw failure('PLANNER_TIMEZONE 必须是有效的 IANA 时区，例如 Asia/Shanghai。')
    }
    // The database uses the runtime timezone only when creating settings.
    // Reopening an existing data directory preserves its saved timezone.
    configured.TZ = timezone
  }
  // A Mac launcher lifetime must not accidentally govern a cloud service.
  delete configured.PLANNER_PARENT_PID
  return configured
}

export function startCloud(env = process.env, options = {}) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 13))
    throw failure('云部署需要支持 node:sqlite 的 Node.js 22.13 或更新版本。')
  return spawn(process.execPath, [entry], {
    env: cloudEnvironment(env),
    stdio: options.stdio ?? 'inherit',
  })
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const child = startCloud()
    const signals = ['SIGTERM', 'SIGINT']
    const forward = signal => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    }
    const handlers = signals.map(signal => {
      const handler = () => forward(signal)
      process.on(signal, handler)
      return [signal, handler]
    })
    child.once('error', () => {
      console.error('云端服务未能启动，请检查运行环境和私有配置。')
      process.exitCode = 1
    })
    child.once('exit', (code, signal) => {
      for (const [name, handler] of handlers) process.off(name, handler)
      process.exitCode = code ?? (signal ? 1 : 0)
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
