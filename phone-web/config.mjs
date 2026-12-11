import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export function readConfig(dataDir) {
  try {
    const value = JSON.parse(readFileSync(join(dataDir, 'iphone-web.json'), 'utf8'))
    if (typeof value !== 'object' || !value || Array.isArray(value)) throw Error('手机网页设置无效')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return { enabled: false, provider: 'ssh', origin: null }
    throw error
  }
}
export function updateConfig(dataDir, change) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  // SQLite's process-safe lock is released by the OS after a crash. No stale
  // lock-file deletion can accidentally remove another process's fresh lock.
  const mutexPath = join(dataDir, 'iphone-web-control.sqlite')
  writeFileSync(mutexPath, '', { flag: 'a', mode: 0o600 })
  const mutex = new DatabaseSync(mutexPath)
  let locked = false
  const file = join(dataDir, 'iphone-web.json')
  const next = file + '.' + randomUUID() + '.tmp'
  try {
    mutex.exec('PRAGMA busy_timeout=1500; BEGIN IMMEDIATE')
    locked = true
    const value = change(readConfig(dataDir))
    if (value === null) { mutex.exec('COMMIT'); locked = false; return null }
    writeFileSync(next, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    renameSync(next, file)
    mutex.exec('COMMIT'); locked = false
    return value
  } catch (error) {
    if (locked) mutex.exec('ROLLBACK')
    throw error
  } finally {
    mutex.close()
    try { unlinkSync(next) } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
}
export const writeConfig = (dataDir, value) => updateConfig(dataDir, () => value)

export function publicOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('手机网页需要有效的 HTTPS 地址')
  return url.origin
}
