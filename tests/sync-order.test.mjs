import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run, snapshot } from '../apple/scriptable/bridge.mjs'
import { recordSyncFailure, syncStatus } from '../server/sync-state.mjs'
import { acquireBackupLease } from '../server/data-lease.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dayfold-sync-order-'))
  const dataDir = join(root, 'data'), dir = join(root, 'drive')
  mkdirSync(dataDir, { mode: 0o700 }); mkdirSync(dir, { mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const feed = (revision, at) => ({ ...snapshot([], [], { timezone: 'Asia/Shanghai' }, new Date(at), 1), revision })
  const options = { dataDir, dir, fetchData: async () => feed(0, '2030-01-01T00:00:00.000Z') }
  return { root, dataDir, dir, feed, options }
}

test('same-generation older revision with a later timestamp never replaces a newer published revision', async t => {
  const f = fixture(t)
  await run('enable', f.options)
  let finishOld
  const old = run('sync', { ...f.options, fetchData: () => new Promise(resolve => { finishOld = resolve }) })
  assert.equal(typeof finishOld, 'function')
  await run('sync', { ...f.options, fetchData: async () => f.feed(2, '2030-01-01T00:00:01.000Z') })
  finishOld(f.feed(1, '2030-01-01T00:00:02.000Z'))
  await old
  const published = JSON.parse(readFileSync(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal(published.revision, 2)
  const status = syncStatus(f.dataDir, { revision: 2 })
  assert.equal(status.export.state, 'exported')
  assert.equal(status.export.exportedRevision, 2)
  assert.equal(status.export.exportedAt, published.at)
})

test('backup lease rejects a newly started bridge writer and preserves configuration and published feed', async t => {
  const f = fixture(t)
  await run('enable', f.options)
  const stateFile = join(f.dataDir, 'scriptable-sync.sqlite')
  const feedFile = join(f.dir, 'dayfold-widget-v1.json')
  const beforeState = readFileSync(stateFile), beforeFeed = readFileSync(feedFile)
  const release = acquireBackupLease(f.dataDir)
  try {
    await assert.rejects(run('sync', { ...f.options, fetchData: async () => f.feed(1, '2030-01-01T00:00:01.000Z') }), /运行实例|受控备份|租约/)
    assert.deepEqual(readFileSync(stateFile), beforeState)
    assert.deepEqual(readFileSync(feedFile), beforeFeed)
  } finally { release() }
})

test('backup lease rejects persistent failure diagnostics before any SQLite writes', async t => {
  const f = fixture(t)
  await run('enable', f.options)
  const stateFile = join(f.dataDir, 'scriptable-sync.sqlite'), before = readFileSync(stateFile)
  const release = acquireBackupLease(f.dataDir)
  try {
    assert.throws(() => recordSyncFailure(f.dataDir), /运行实例|受控备份|租约/)
    assert.deepEqual(readFileSync(stateFile), before)
  } finally { release() }
  assert.equal(syncStatus(f.dataDir, { revision: 0 }).export.lastError, null)
})

test('legacy disabled config without a pending column stays disabled in read-only sync status', t => {
  const f = fixture(t)
  const file = join(f.dataDir, 'scriptable-sync.sqlite')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE config(singleton INTEGER PRIMARY KEY,owner TEXT,enabled INTEGER,scriptHash TEXT,generation INTEGER); INSERT INTO config VALUES(1,'fixture',0,NULL,0)")
  db.close()
  const before = readFileSync(file)
  const status = syncStatus(f.dataDir, { revision: 0 })
  assert.equal(status.export.enabled, false)
  assert.equal(status.export.state, 'disabled')
  assert.deepEqual(readFileSync(file), before, 'status must not migrate the legacy database')
  const check = new DatabaseSync(file, { readOnly: true })
  assert.ok(!check.prepare('PRAGMA table_info(config)').all().some(column => column.name === 'pending'))
  check.close()
})
