import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { acquireRuntimeLease } from './data-lease.mjs'

export function ensureExportState(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS export_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    lastAttemptAt TEXT, attemptedRevision INTEGER,
    exportedRevision INTEGER, exportedAt TEXT, lastError TEXT
  ); INSERT OR IGNORE INTO export_state(singleton) VALUES(1)`)
}

export function exportAttempt(db, revision = null) {
  db.prepare('UPDATE export_state SET lastAttemptAt=?,attemptedRevision=?,lastError=NULL WHERE singleton=1')
    .run(new Date().toISOString(), Number.isSafeInteger(revision) ? revision : null)
}

export function exportSuccess(db, feed) {
  db.prepare('UPDATE export_state SET attemptedRevision=?,exportedRevision=?,exportedAt=?,lastError=NULL WHERE singleton=1')
    .run(Number.isSafeInteger(feed?.revision) ? feed.revision : null,
      Number.isSafeInteger(feed?.revision) ? feed.revision : null, feed?.at || new Date().toISOString())
}

export function exportFailure(db) {
  // Deliberately do not persist raw errors: they can contain paths or secrets.
  db.prepare('UPDATE export_state SET lastError=? WHERE singleton=1')
    .run('摘要暂未导出，请确认 Mac 服务和 iCloud 云盘可用。')
}

export function recordSyncFailure(dataDir) {
  const path = join(dataDir, 'scriptable-sync.sqlite')
  if (!existsSync(path)) return
  const release = acquireRuntimeLease(dataDir)
  let db
  try { db = new DatabaseSync(path); db.exec('PRAGMA busy_timeout=100'); ensureExportState(db); exportAttempt(db); exportFailure(db) }
  finally { try { db?.close() } finally { release() } }
}

export function syncStatus(dataDir, version) {
  // This service can only observe this host's exporter. A bridge on another Mac
  // keeps its own state, so absent local configuration is not proof of disablement.
  const result = { ...version, export: { enabled: null, state: 'unknown' },
    phone: { state: 'unknown' }, homeScreen: { state: 'unknown' } }
  const path = join(dataDir, 'scriptable-sync.sqlite')
  if (!existsSync(path)) return result
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    db.exec('PRAGMA busy_timeout=100')
    const config = db.prepare('SELECT enabled FROM config WHERE singleton=1').get()
    if (!config) return result
    if (!config.enabled) {
      result.export = { enabled: false, state: 'disabled' }
      return result
    }
    const columns = db.prepare('PRAGMA table_info(config)').all().map(column => column.name)
    const pending = columns.includes('pending') && db.prepare('SELECT pending FROM config WHERE singleton=1').get()?.pending
    result.export = { enabled: true, state: pending ? 'waiting' : 'unknown' }
    const hasState = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='export_state'").get()
    const state = hasState && db.prepare('SELECT lastAttemptAt,attemptedRevision,exportedRevision,exportedAt,lastError FROM export_state WHERE singleton=1').get()
    if (state) {
      const { attemptedRevision, ...publicState } = state
      Object.assign(result.export, publicState)
      if (!pending) result.export.state = state.exportedRevision === version.revision && state.exportedAt
        ? 'exported' : state.lastError ? 'error'
          : state.exportedAt && state.exportedRevision === null ? 'unknown'
            : state.lastAttemptAt ? 'pending' : 'unknown'
    }
  } catch {
    result.export = { ...result.export, state: 'unknown' }
  } finally { db?.close() }
  return result
}
