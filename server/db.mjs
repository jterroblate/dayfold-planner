import { DatabaseSync } from 'node:sqlite'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  linkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { acquireRuntimeLease } from './data-lease.mjs'

export const defaultDataDir = resolve(
  process.env.PLANNER_DATA_DIR || fileURLToPath(new URL('../.planner/', import.meta.url)),
)
export const supportedSchemaVersion = 3
export const secret = () => randomBytes(32).toString('base64url')
export const hash = (value) => createHash('sha256').update(value).digest('hex')
export const matches = (candidate, actual) =>
  typeof candidate === 'string' &&
  timingSafeEqual(Buffer.from(hash(candidate)), Buffer.from(hash(actual)))

export function loadCredentials(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'credentials.json')
  let keys
  try {
    keys = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const release = acquireRuntimeLease(dir)
    try {
    const scratch = join(dir, '.credentials-' + secret())
    writeFileSync(
      scratch,
      JSON.stringify({
        password: secret(),
        token: secret(),
        widgetToken: secret(),
      }),
      { mode: 0o600, flag: 'wx' },
    )
    try {
      linkSync(scratch, path)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    } finally {
      unlinkSync(scratch)
    }
    keys = JSON.parse(readFileSync(path, 'utf8'))
    } finally { release() }
  }
  const result = {
    password: process.env.PLANNER_PASSWORD ?? keys.password,
    token: process.env.PLANNER_TOKEN ?? keys.token,
    widgetToken: process.env.PLANNER_WIDGET_TOKEN ?? keys.widgetToken,
  }
  if (
    Object.values(result).some(
      (value) => typeof value !== 'string' || !value.trim(),
    )
  )
    throw new Error('登录口令和访问令牌不能为空')
  if (new Set(Object.values(result)).size !== 3)
    throw new Error('登录口令、Agent 令牌与只读令牌必须分别设置')
  return result
}

export function openStore(dir = defaultDataDir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const release = acquireRuntimeLease(dir)
  let db
  try {
  const file = join(dir, 'planner.sqlite')
  // Create with restrictive permissions before SQLite creates the WAL sidecars.
  writeFileSync(file, '', { flag: 'a', mode: 0o600 })
  chmodSync(file, 0o600)
  db = new DatabaseSync(file)
  const close = db.close.bind(db)
  let closed = false
  db.close = () => {
    if (closed) return
    close()
    closed = true
    release()
  }
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;',
  )
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version > supportedSchemaVersion) throw new Error('数据库版本高于当前程序支持的版本')
    if (!version) {
      db.exec(
        readFileSync(
          new URL('./migrations/001-planner.sql', import.meta.url),
          'utf8',
        ),
      )
      db.prepare('INSERT INTO settings VALUES(1, 3, ?, ?)').run(
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        'system',
      )
      db.exec('PRAGMA user_version=1')
    }
    if (version < 2) {
      db.exec(readFileSync(new URL('./migrations/002-task-start-reminder.sql', import.meta.url), 'utf8'))
      db.exec('PRAGMA user_version=2')
    }
    if (version < 3) {
      db.exec(readFileSync(new URL('./migrations/003-workspace-state.sql', import.meta.url), 'utf8'))
      db.exec('PRAGMA user_version=3')
    }
    for (const table of ['sessions', 'tickets'])
      db.prepare('DELETE FROM ' + table + ' WHERE expires <= ?').run(Date.now())
  })
  return db
  } catch (error) {
    if (db) { try { db.close() } catch {} }
    else release()
    throw error
  }
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
