import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createBackup, previewRestore, restoreBackup, verifyBackup } from '../server/backup.mjs'
import { acquireBackupLease, acquireRuntimeLease, dataLeaseDirectory } from '../server/data-lease.mjs'
import { loadCredentials, openStore, supportedSchemaVersion } from '../server/db.mjs'

let root, source, bundle, serial = 0
const next = name => join(root, name + '-' + (++serial))
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'))
const writeJSON = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
function addTask(db, id, title = 'PRIVATE-TASK-TITLE') {
  db.prepare(`INSERT INTO tasks(id,title,priority,status,progress,sortOrder,createdAt,updatedAt)
    VALUES(?,?,'high','todo',25,0,'2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z')`).run(id, title)
}
function fixture(dir) {
  mkdirSync(dir, { mode: 0o700 })
  loadCredentials(dir)
  const db = openStore(dir)
  addTask(db, 'course')
  db.prepare(`INSERT INTO events(id,title,startAt,endAt,taskId,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)`)
    .run('linked', 'PRIVATE-CLASS-TITLE', '2026-12-11T00:00:00.000Z', '2026-12-11T01:00:00.000Z', 'course', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')
  db.prepare(`INSERT INTO events(id,title,startAt,endAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)`)
    .run('appointment', 'PRIVATE-APPOINTMENT', '2026-12-11T02:00:00.000Z', '2026-12-11T03:00:00.000Z', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')
  db.prepare('INSERT INTO sessions VALUES (?,?)').run('fixture-session-hash', 1)
  db.prepare('INSERT INTO tickets VALUES (?,?)').run('fixture-ticket-hash', 1)
  db.close()
  const ledger = new DatabaseSync(join(dir, 'notification-ledger.sqlite'))
  ledger.exec('CREATE TABLE sent(key TEXT PRIMARY KEY, at INTEGER NOT NULL)')
  ledger.prepare('INSERT INTO sent VALUES (?,?)').run('task/course/fixture/0', 1234)
  ledger.close()
  const sync = new DatabaseSync(join(dir, 'scriptable-sync.sqlite'))
  sync.exec('CREATE TABLE config(singleton INTEGER PRIMARY KEY, owner TEXT, enabled INTEGER, generation INTEGER)')
  sync.prepare('INSERT INTO config VALUES(1,?,1,7)').run('PRIVATE-SCRIPTABLE-OWNER')
  sync.close()
  const control = new DatabaseSync(join(dir, 'iphone-web-control.sqlite')); control.close()
  writeJSON(join(dir, 'iphone-web.json'), { enabled: true, ssh: { identityFile: '/fixture-only/external-key' }, fixtureSecret: 'PRIVATE-CONFIG-SECRET' })
  mkdirSync(join(dir, 'iphone-lan'), { mode: 0o700 })
  writeJSON(join(dir, 'iphone-lan/identity-127.0.0.1.json'), { key: 'PRIVATE-PAIRING-KEY', cert: 'fixture', token: 'PRIVATE-PAIRING-TOKEN' })
}
function cloneBundle() {
  const dir = next('copy')
  cpSync(bundle, dir, { recursive: true })
  function privateDirs(at) {
    chmodSync(at, 0o700)
    for (const name of readdirSync(at)) if (lstatSync(join(at, name)).isDirectory()) privateDirs(join(at, name))
  }
  privateDirs(dir)
  return dir
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'dayfold-backup-test-'))
  source = join(root, 'source'); bundle = join(root, 'bundle')
  fixture(source)
  createBackup({ sourceDir: source, outputDir: bundle, stopped: true })
})
after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

test('complete private bundle verifies auth, configuration, ledger and linked/independent event counts', () => {
  const checked = verifyBackup({ bundleDir: bundle })
  assert.equal(checked.summary.schemaVersion, supportedSchemaVersion)
  assert.equal(checked.summary.tasks, 1)
  assert.equal(checked.summary.events, 2)
  assert.equal(checked.summary.linkedEvents, 1)
  assert.equal(checked.summary.notificationLedgerIncluded, true)
  assert.equal(checked.manifest.databases.find(db => db.path === 'notification-ledger.sqlite').counts.sent, 1)
  assert.equal(checked.manifest.databases.find(db => db.path === 'planner.sqlite').counts.sessions, 1, 'verification never expires sessions')
  const text = readFileSync(join(bundle, 'manifest.json'), 'utf8') + JSON.stringify(checked.summary)
  for (const secret of ['PRIVATE-', source, readJSON(join(source, 'credentials.json')).token]) assert.ok(!text.includes(secret))
  assert.equal(lstatSync(bundle).mode & 0o777, 0o700)
  for (const entry of checked.manifest.files) assert.equal(lstatSync(join(bundle, 'data', entry.path)).mode & 0o777, 0o600)
})

test('restore requires a reviewed target-bound token, creates only a new isolated directory, and preserves every byte', () => {
  const target = next('restored')
  const preview = restoreBackup({ bundleDir: bundle, targetDir: target })
  assert.equal(preview.requiresConfirmation, true)
  assert.equal(existsSync(target), false)
  assert.throws(() => restoreBackup({ bundleDir: bundle, targetDir: target, confirm: true }), /预览/)
  assert.throws(() => restoreBackup({ bundleDir: bundle, targetDir: next('different'), confirm: true, previewToken: preview.previewToken }), /预览/)
  const result = restoreBackup({ bundleDir: bundle, targetDir: target, confirm: true, previewToken: preview.previewToken })
  assert.equal(result.restored, true)
  const manifest = readJSON(join(bundle, 'manifest.json'))
  for (const entry of manifest.files) assert.deepEqual(readFileSync(join(target, entry.path)), readFileSync(join(source, entry.path)))
  const db = new DatabaseSync(join(target, 'planner.sqlite'), { readOnly: true })
  assert.equal(db.prepare("SELECT taskId FROM events WHERE id='linked'").get().taskId, 'course')
  assert.equal(db.prepare("SELECT taskId FROM events WHERE id='appointment'").get().taskId, null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 1)
  db.close()
})

test('existing target, default directory, source directory and nested source are never overwritten', () => {
  const target = next('existing'); mkdirSync(target, { mode: 0o700 }); writeFileSync(join(target, 'keep'), 'untouched')
  for (const dir of [target, source, join(source, 'restore-inside-source'), resolve('.planner/restore-inside-default')])
    assert.throws(() => previewRestore({ bundleDir: bundle, targetDir: dir }))
  assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'untouched')
  assert.throws(() => createBackup({ sourceDir: source, outputDir: bundle, stopped: true }), /已存在/)
})

test('backup fails closed without stop attestation and with runtime leases or live SQLite handles', () => {
  assert.throws(() => createBackup({ sourceDir: source, outputDir: next('no-attestation') }), /--stopped/)
  const release = acquireRuntimeLease(source)
  try { assert.throws(() => createBackup({ sourceDir: source, outputDir: next('runtime'), stopped: true }), /运行实例/) } finally { release() }
  const db = new DatabaseSync(join(source, 'planner.sqlite'))
  try { assert.throws(() => createBackup({ sourceDir: source, outputDir: next('live'), stopped: true }), /仍被进程打开/) } finally { db.close() }
})

test('runtime leases allow multiple holders, block backup, and release idempotently', () => {
  const a = acquireRuntimeLease(source), b = acquireRuntimeLease(source)
  assert.throws(() => acquireBackupLease(source), /运行实例/)
  a(); a()
  assert.throws(() => acquireBackupLease(source), /运行实例/)
  b()
  const backup = acquireBackupLease(source)
  assert.throws(() => acquireRuntimeLease(source), /运行实例/)
  backup(); backup()
})

test('confirmed dead runtime lease is reclaimed after abnormal exit, while backup and unknown guard stay fail-closed', () => {
  const dir = next('crash'); mkdirSync(dir, { mode: 0o700 })
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireRuntimeLease } from ${JSON.stringify(new URL('../server/data-lease.mjs', import.meta.url).href)}; acquireRuntimeLease(process.argv[1]); process.exit(0)`, dir], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  const release = acquireRuntimeLease(dir); release()
  assert.deepEqual(readdirSync(dataLeaseDirectory(dir)), [])
  const deadBackup = spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireBackupLease } from ${JSON.stringify(new URL('../server/data-lease.mjs', import.meta.url).href)}; acquireBackupLease(process.argv[1]); process.exit(0)`, dir], { encoding: 'utf8' })
  assert.equal(deadBackup.status, 0)
  assert.throws(() => acquireRuntimeLease(dir), /残留备份租约/)
  const other = next('guard'); mkdirSync(other, { mode: 0o700 })
  const control = dataLeaseDirectory(other); mkdirSync(control, { mode: 0o700 }); mkdirSync(join(control, 'guard'), { mode: 0o700 })
  assert.throws(() => acquireBackupLease(other), /guard/)
})

test('offline WAL is preserved and committed records outside the main SQLite file survive restore', () => {
  const dir = next('wal-source'); fixture(dir)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { DatabaseSync } from 'node:sqlite'; const db=new DatabaseSync(process.argv[1]); db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO tasks(id,title,priority,status,progress,sortOrder,createdAt,updatedAt) VALUES('wal-only','fixture','low','todo',0,0,'2026-12-10','2026-12-10')"); process.exit(0)`, join(dir, 'planner.sqlite')], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.ok(existsSync(join(dir, 'planner.sqlite-wal')))
  const out = next('wal-bundle')
  const result = createBackup({ sourceDir: dir, outputDir: out, stopped: true })
  assert.equal(result.tasks, 2)
  const target = next('wal-restored'), preview = previewRestore({ bundleDir: out, targetDir: target })
  restoreBackup({ bundleDir: out, targetDir: target, confirm: true, previewToken: preview.previewToken })
  const db = new DatabaseSync(join(target, 'planner.sqlite'), { readOnly: true })
  assert.equal(db.prepare("SELECT title FROM tasks WHERE id='wal-only'").get().title, 'fixture')
  db.close()
})

test('schema 2 backup and restore remain schema 2 without executing migrations or expiry cleanup', () => {
  const dir = next('schema-two'); fixture(dir)
  const db = new DatabaseSync(join(dir, 'planner.sqlite'))
  for (const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all()) db.exec('DROP TRIGGER "' + row.name + '"')
  db.exec('DROP TABLE workspace_state; PRAGMA user_version=2;')
  db.close()
  const out = next('schema-two-bundle'), target = next('schema-two-restored')
  assert.equal(createBackup({ sourceDir: dir, outputDir: out, stopped: true }).schemaVersion, 2)
  const preview = previewRestore({ bundleDir: out, targetDir: target })
  restoreBackup({ bundleDir: out, targetDir: target, confirm: true, previewToken: preview.previewToken })
  const restored = new DatabaseSync(join(target, 'planner.sqlite'), { readOnly: true })
  assert.equal(restored.prepare('PRAGMA user_version').get().user_version, 2)
  assert.equal(restored.prepare('SELECT count(*) AS n FROM sessions').get().n, 1)
  assert.equal(restored.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='workspace_state'").get().n, 0)
  restored.close()
})

test('tampered private config, damaged SQLite, missing and unexpected files are rejected', () => {
  for (const mutation of [
    dir => writeFileSync(join(dir, 'data/credentials.json'), '{"token":"tampered"}'),
    dir => writeFileSync(join(dir, 'data/planner.sqlite'), 'damaged'),
    dir => rmSync(join(dir, 'data/notification-ledger.sqlite')),
    dir => writeFileSync(join(dir, 'data/unexpected'), 'surprise', { mode: 0o600 }),
    dir => writeFileSync(join(dir, 'unexpected'), 'surprise', { mode: 0o600 }),
  ]) {
    const dir = cloneBundle(); mutation(dir)
    assert.throws(() => verifyBackup({ bundleDir: dir }), /未知|hash|损坏/)
  }
})

test('loose private permissions and symbolic links are rejected', () => {
  const dir = cloneBundle(); chmodSync(join(dir, 'data/credentials.json'), 0o644)
  assert.throws(() => verifyBackup({ bundleDir: dir }), /0600/)
  const looseDir = cloneBundle(); chmodSync(looseDir, 0o755)
  assert.throws(() => verifyBackup({ bundleDir: looseDir }), /0700/)
  const link = cloneBundle(); rmSync(join(link, 'data/credentials.json')); symlinkSync(join(source, 'credentials.json'), join(link, 'data/credentials.json'))
  assert.throws(() => verifyBackup({ bundleDir: link }), /链接/)
  const sourceLink = next('source-link'); symlinkSync(source, sourceLink)
  assert.throws(() => createBackup({ sourceDir: sourceLink, outputDir: next('link-backup'), stopped: true }), /普通目录/)
})

test('manifest traversal, absolute paths, unknown fields, duplicate paths and unsupported versions are rejected', () => {
  for (const mutation of [
    value => { value.files[0].path = '../outside' },
    value => { value.files[0].path = '/outside' },
    value => { value.files[0].unknown = true },
    value => { value.files.push(value.files[0]) },
    value => { value.unknown = true },
    value => { value.version = 99 },
    value => { value.programSchemaVersion = supportedSchemaVersion + 1 },
    value => { value.databases[0].unknown = true },
  ]) {
    const dir = cloneBundle(), manifest = readJSON(join(dir, 'manifest.json')); mutation(manifest)
    writeJSON(join(dir, 'manifest.json'), manifest)
    assert.throws(() => verifyBackup({ bundleDir: dir }), /manifest|格式|版本/)
  }
})

test('SQLite corruption and schema mismatch fail even when attacker updates the file hash', () => {
  for (const mode of ['corrupt', 'version', 'foreign-key']) {
    const dir = cloneBundle(), file = join(dir, 'data/planner.sqlite')
    if (mode === 'corrupt') writeFileSync(file, 'not SQLite')
    else {
      const db = new DatabaseSync(file)
      if (mode === 'version') db.exec('PRAGMA user_version=' + (supportedSchemaVersion + 1))
      else db.exec("PRAGMA foreign_keys=OFF; UPDATE events SET taskId='nonexistent' WHERE id='linked'")
      db.close()
    }
    const manifest = readJSON(join(dir, 'manifest.json')), entry = manifest.files.find(entry => entry.path === 'planner.sqlite')
    const bytes = readFileSync(file); entry.size = bytes.length; entry.sha256 = createHash('sha256').update(bytes).digest('hex')
    writeJSON(join(dir, 'manifest.json'), manifest)
    assert.throws(() => verifyBackup({ bundleDir: dir }), /SQLite|schema|外键/)
  }
})

test('failed backup removes only its newly created output and releases the backup lease', () => {
  const dir = next('bad-source'); fixture(dir)
  symlinkSync(join(dir, 'credentials.json'), join(dir, 'unsafe-link'))
  const output = next('failed-output')
  assert.throws(() => createBackup({ sourceDir: dir, outputDir: output, stopped: true }), /链接/)
  assert.equal(existsSync(output), false)
  assert.ok(existsSync(join(dir, 'credentials.json')))
  assert.deepEqual(readdirSync(dataLeaseDirectory(dir)), [])
  rmSync(join(dir, 'unsafe-link'))
  writeFileSync(join(dir, 'unknown.sqlite'), 'broken', { mode: 0o600 })
  assert.throws(() => createBackup({ sourceDir: dir, outputDir: output, stopped: true }), /未知 SQLite/)
  assert.equal(existsSync(output), false)
  assert.deepEqual(readdirSync(dataLeaseDirectory(dir)), [])
})

test('CLI requires explicit paths, previews before confirmation, and never prints fixture secrets', () => {
  const cli = fileURLToPath(new URL('../scripts/backup.mjs', import.meta.url))
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  const checked = run(['verify', '--bundle', bundle])
  assert.equal(checked.status, 0, checked.stderr)
  assert.equal(JSON.parse(checked.stdout).verified, true)
  assert.ok(!checked.stdout.includes('PRIVATE-'))
  assert.equal(run(['create', '--stopped']).status, 1)
  assert.equal(run(['restore', '--bundle', bundle, '--target', next('cli-confirm'), '--confirm']).status, 1)
  assert.equal(run(['verify', '--bundle', bundle, '--unknown']).status, 1)
  const target = next('cli-restored'), preview = run(['restore', '--bundle', bundle, '--target', target])
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(existsSync(target), false)
  const restored = run(['restore', '--bundle', bundle, '--target', target, '--confirm', '--preview-token', JSON.parse(preview.stdout).previewToken])
  assert.equal(restored.status, 0, restored.stderr)
  assert.equal(JSON.parse(restored.stdout).restored, true)
})
