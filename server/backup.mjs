import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { defaultDataDir, supportedSchemaVersion } from './db.mjs'
import { acquireBackupLease, dataDirectoryId } from './data-lease.mjs'

const FORMAT = 'dayfold-offline-backup'
const VERSION = 1
const knownDatabases = new Set(['planner.sqlite', 'notification-ledger.sqlite', 'scriptable-sync.sqlite', 'iphone-web-control.sqlite'])
const hash = value => createHash('sha256').update(value).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const fail = message => { throw Error(message) }
const inside = (child, parent) => child === parent || child.startsWith(parent + sep)
const own = value => !process.getuid || value.uid === process.getuid()

function inputPath(value, label) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value) || value.split(/[\\/]/).includes('..'))
    fail(label + '必须显式填写有效路径，不能包含 ..。')
  return resolve(value)
}
function existingDirectory(value, label, { privateMode = false } = {}) {
  const path = inputPath(value, label)
  const info = lstatSync(path)
  if (!info.isDirectory() || info.isSymbolicLink() || !own(info) || (privateMode && (info.mode & 0o777) !== 0o700))
    fail(label + '必须是本人拥有的普通目录' + (privateMode ? '，权限为 0700。' : '。'))
  return realpathSync(path)
}
function absentDestination(value, label) {
  const path = inputPath(value, label)
  try { lstatSync(path); fail(label + '已存在；不会覆盖或使用已有目录。') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const parent = existingDirectory(dirname(path), label + '的父目录')
  return join(parent, basename(path))
}
function validRelative(path) {
  return typeof path === 'string' && !!path && !isAbsolute(path) && !path.includes('\\') &&
    !/[\x00-\x1f\x7f]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..')
}
function privateFile(path) {
  const info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !own(info) || (info.mode & 0o777) !== 0o600)
    fail('备份中的文件必须是本人拥有的单链接普通文件，权限为 0600。')
  return info
}
function fileBytes(path, { privateMode = false } = {}) {
  const before = privateMode ? privateFile(path) : lstatSync(path)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !own(before))
    fail('数据目录含链接、特殊文件或非本人文件；已拒绝备份。')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd)
    if (opened.dev !== before.dev || opened.ino !== before.ino) fail('读取期间文件发生替换；请停服务后重试。')
    const bytes = readFileSync(fd)
    const after = fstatSync(fd)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
      fail('读取期间文件发生变动；请停服务后重试。')
    return bytes
  } finally { closeSync(fd) }
}
function inventory(dir, { privateMode = false } = {}) {
  const files = [], directories = []
  function walk(at, prefix = '') {
    for (const name of readdirSync(at).sort()) {
      const path = prefix ? prefix + '/' + name : name
      if (!validRelative(path)) fail('目录中存在不支持的路径名。')
      const full = join(at, name), info = lstatSync(full)
      if (info.isSymbolicLink() || !own(info)) fail('目录中含符号链接或非本人文件。')
      if (info.isDirectory()) {
        if (privateMode && (info.mode & 0o777) !== 0o700) fail('备份子目录权限必须为 0700。')
        directories.push(path); walk(full, path)
      } else {
        const bytes = fileBytes(full, { privateMode })
        files.push({ path, size: bytes.length, sha256: hash(bytes) })
      }
    }
  }
  walk(dir)
  return { directories: directories.sort(), files: files.sort((a, b) => a.path.localeCompare(b.path, 'en')) }
}
function same(a, b, message) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(message) }
function copyInventory(source, target, inventory) {
  for (const path of [...inventory.directories].sort((a, b) => a.split('/').length - b.split('/').length))
    mkdirSync(join(target, path), { mode: 0o700 })
  for (const entry of inventory.files) {
    const bytes = fileBytes(join(source, entry.path))
    if (bytes.length !== entry.size || hash(bytes) !== entry.sha256) fail('复制期间数据变化或备份被修改；已中止。')
    writeFileSync(join(target, entry.path), bytes, { mode: 0o600, flag: 'wx' })
  }
}

// A negative health probe is not a stop guarantee. Check *all* open files under
// the chosen directory; no fallback proceeds when lsof cannot run reliably.
export function assertOfflineSource(dir) {
  const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof'
  const result = spawnSync(lsof, ['-nP', '-Fpcn', '+D', dir], { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
  if (result.error || result.signal || result.stderr?.trim() || ![0, 1].includes(result.status))
    fail('无法可靠检查目录的打开句柄（需要 lsof 且无权限警告）；已拒绝备份。')
  if (result.stdout?.trim() || result.status === 0)
    fail('数据目录仍被进程打开；请退出应用、提醒及辅助进程后再备份。')
  for (const entry of inventory(dir).files) {
    if (!entry.path.endsWith('-runtime.json')) continue
    let runtime
    try { runtime = JSON.parse(fileBytes(join(dir, entry.path)).toString('utf8')) } catch { fail('运行记录无法核实；请先人工检查。') }
    if (!Number.isSafeInteger(runtime.pid) || runtime.pid < 1) fail('运行记录无法核实；已拒绝备份。')
    try { process.kill(runtime.pid, 0); fail('辅助进程仍在运行；请先退出。') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}

function databaseMetadata(dataDir, entries) {
  const sqlite = entries.files.filter(entry => entry.path.endsWith('.sqlite'))
  if (!sqlite.some(entry => entry.path === 'planner.sqlite')) fail('缺少 planner.sqlite，不能制作完整备份。')
  if (sqlite.some(entry => !knownDatabases.has(entry.path))) fail('存在未知 SQLite 文件；当前版本无法验证，已拒绝。')
  for (const entry of entries.files) {
    if (/\.sqlite-(wal|shm|journal)$/.test(entry.path) && !sqlite.some(db => entry.path.startsWith(db.path + '-')))
      fail('存在无主 SQLite sidecar，不能验证一致性。')
    if (entry.path.endsWith('-journal')) fail('存在回滚日志；请正常退出或由原应用完成恢复后重试。')
    if (!knownDatabases.has(entry.path) && fileBytes(join(dataDir, entry.path)).subarray(0, 16).toString() === 'SQLite format 3\u0000')
      fail('存在未登记 SQLite 文件；当前版本无法验证，已拒绝。')
  }
  // Read-only SQLite may update WAL shared-memory bookkeeping. Only disposable
  // copies are ever opened, keeping source and bundle byte-for-byte unchanged.
  const scratch = mkdtempSync(join(tmpdir(), 'dayfold-backup-check-'))
  try {
    copyInventory(dataDir, scratch, entries)
    return sqlite.map(entry => {
      let db
      try {
        db = new DatabaseSync(join(scratch, entry.path), { readOnly: true })
        db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;')
        const check = db.prepare('PRAGMA quick_check').all()
        if (check.length !== 1 || check[0].quick_check !== 'ok') fail('SQLite 完整性检查未通过。')
        if (db.prepare('PRAGMA foreign_key_check').all().length) fail('SQLite 外键检查未通过。')
        const userVersion = db.prepare('PRAGMA user_version').get().user_version
        if (entry.path === 'planner.sqlite' ? userVersion < 1 || userVersion > supportedSchemaVersion : userVersion !== 0)
          fail('数据库 schema 版本不受当前程序支持；不会自动迁移。')
        const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all()
        const tables = new Set(schema.filter(row => row.type === 'table').map(row => row.name))
        const names = entry.path === 'planner.sqlite'
          ? ['tasks', 'events', 'settings', 'sessions', 'tickets', 'logs', 'requests', ...(userVersion >= 3 ? ['workspace_state'] : [])]
          : entry.path === 'notification-ledger.sqlite' ? ['sent'] : entry.path === 'scriptable-sync.sqlite' ? ['config'] : []
        if (names.some(name => !tables.has(name))) fail('数据库缺少必要业务表。')
        const counts = Object.fromEntries(names.map(name => [name, db.prepare('SELECT count(*) AS n FROM "' + name + '"').get().n]))
        if (entry.path === 'planner.sqlite') {
          counts.linkedEvents = db.prepare('SELECT count(*) AS n FROM events JOIN tasks ON events.taskId=tasks.id').get().n
          if (counts.settings !== 1) fail('数据库设置记录不完整。')
          // Prepare the actual business read shape without executing writes,
          // migrations, expiry cleanup or application-defined triggers.
          db.prepare('SELECT id,title,status,progress,startAt,dueAt,version FROM tasks LIMIT 1').get()
          db.prepare('SELECT id,title,startAt,endAt,taskId,version FROM events LIMIT 1').get()
          if (userVersion >= 2) db.prepare('SELECT startReminderMinutes FROM tasks LIMIT 1').get()
        }
        return { path: entry.path, userVersion, quickCheck: 'ok', foreignKeyViolations: 0, schemaSha256: hash(JSON.stringify(schema)), counts }
      } catch (error) {
        if (/schema|SQLite|业务|设置/.test(error.message) && !/\n/.test(error.message)) throw error
        fail('SQLite 只读业务检查失败；备份未通过验证。')
      } finally { db?.close() }
    })
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

function keys(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...names].sort().join(',')) fail('manifest 含未知或缺失字段。')
}
function validateManifest(value) {
  keys(value, ['format', 'version', 'createdAt', 'sourceId', 'programSchemaVersion', 'directories', 'files', 'databases'])
  if (value.format !== FORMAT || value.version !== VERSION || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.createdAt) ||
      !/^[a-f0-9]{64}$/.test(value.sourceId) || !Number.isSafeInteger(value.programSchemaVersion) || value.programSchemaVersion < 1 || value.programSchemaVersion > supportedSchemaVersion)
    fail('备份格式或程序 schema 版本不兼容。')
  if (!Array.isArray(value.directories) || !Array.isArray(value.files) || !Array.isArray(value.databases) || !value.files.length || !value.databases.length)
    fail('manifest 清单无效。')
  const seen = new Set()
  for (const path of value.directories) {
    if (!validRelative(path) || seen.has(path)) fail('manifest 目录包含重复或越界路径。')
    seen.add(path)
  }
  for (const entry of value.files) {
    keys(entry, ['path', 'size', 'sha256'])
    if (!validRelative(entry.path) || seen.has(entry.path) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256))
      fail('manifest 文件包含重复、越界或无效条目。')
    seen.add(entry.path)
  }
  const databases = new Set()
  for (const entry of value.databases) {
    keys(entry, ['path', 'userVersion', 'quickCheck', 'foreignKeyViolations', 'schemaSha256', 'counts'])
    if (!knownDatabases.has(entry.path) || databases.has(entry.path) || !value.files.some(file => file.path === entry.path) ||
        !Number.isSafeInteger(entry.userVersion) || entry.userVersion < 0 || entry.userVersion > supportedSchemaVersion ||
        entry.quickCheck !== 'ok' || entry.foreignKeyViolations !== 0 || !/^[a-f0-9]{64}$/.test(entry.schemaSha256) ||
        !entry.counts || typeof entry.counts !== 'object' || Array.isArray(entry.counts) ||
        Object.entries(entry.counts).some(([name, n]) => !/^(tasks|events|settings|sessions|tickets|logs|requests|workspace_state|linkedEvents|sent|config)$/.test(name) || !Number.isSafeInteger(n) || n < 0))
      fail('manifest 数据库元数据无效。')
    databases.add(entry.path)
  }
  return value
}

export function createBackup({ sourceDir, outputDir, stopped = false } = {}) {
  if (stopped !== true) fail('备份前必须退出应用及辅助进程，并显式指定 --stopped。')
  const source = existingDirectory(sourceDir, '源数据目录')
  const output = absentDestination(outputDir, '备份目录')
  if (inside(output, source) || inside(source, output)) fail('备份目录必须位于源数据目录之外。')
  const release = acquireBackupLease(source)
  let created = false
  try {
    assertOfflineSource(source)
    const original = inventory(source)
    mkdirSync(output, { mode: 0o700 }); created = true
    mkdirSync(join(output, 'data'), { mode: 0o700 })
    copyInventory(source, join(output, 'data'), original)
    same(inventory(source), original, '备份期间源文件发生变化；已中止。')
    assertOfflineSource(source)
    const databases = databaseMetadata(join(output, 'data'), original)
    const manifest = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), sourceId: dataDirectoryId(source), programSchemaVersion: supportedSchemaVersion, ...original, databases }
    writeFileSync(join(output, 'manifest.json'), json(manifest), { flag: 'wx', mode: 0o600 })
    const verified = verifyBackup({ bundleDir: output })
    same(inventory(source), original, '备份验证期间源文件发生变化；已中止。')
    assertOfflineSource(source)
    return { ...verified.summary, bundleDir: output }
  } catch (error) {
    if (created) rmSync(output, { recursive: true, force: true })
    throw error
  } finally { release() }
}

export function verifyBackup({ bundleDir } = {}) {
  const bundle = existingDirectory(bundleDir, '备份目录', { privateMode: true })
  same(readdirSync(bundle).sort(), ['data', 'manifest.json'], '备份含缺失或未知顶层条目。')
  existingDirectory(join(bundle, 'data'), '备份数据目录', { privateMode: true })
  const bytes = fileBytes(join(bundle, 'manifest.json'), { privateMode: true })
  if (bytes.length > 8 * 1024 * 1024) fail('manifest 过大；已拒绝。')
  let manifest
  try { manifest = validateManifest(JSON.parse(bytes.toString('utf8'))) } catch (error) {
    if (error instanceof SyntaxError) fail('manifest 不是有效 JSON。')
    throw error
  }
  const actual = inventory(join(bundle, 'data'), { privateMode: true })
  same(actual, { directories: manifest.directories, files: manifest.files }, '备份文件缺失、多出、损坏或 hash 不匹配。')
  const databases = databaseMetadata(join(bundle, 'data'), actual)
  same(databases, manifest.databases, '备份数据库 schema 或业务读回与 manifest 不一致。')
  // The verification operation itself must not alter the bundle.
  same(inventory(join(bundle, 'data'), { privateMode: true }), actual, '验证期间备份文件发生变化。')
  const main = databases.find(db => db.path === 'planner.sqlite')
  return { bundle, manifest, manifestSha256: hash(bytes), summary: { verified: true, formatVersion: VERSION, schemaVersion: main.userVersion, files: actual.files.length, totalBytes: actual.files.reduce((n, entry) => n + entry.size, 0), tasks: main.counts.tasks, events: main.counts.events, linkedEvents: main.counts.linkedEvents, notificationLedgerIncluded: databases.some(db => db.path === 'notification-ledger.sqlite'), containsPrivateCredentialsAndConfiguration: true } }
}

export function previewRestore({ bundleDir, targetDir } = {}) {
  const verified = verifyBackup({ bundleDir })
  const target = absentDestination(targetDir, '隔离恢复目录')
  if (inside(target, verified.bundle) || inside(verified.bundle, target) || hash(target) === verified.manifest.sourceId ||
      [resolve(defaultDataDir), resolve(homedir(), 'Library/Application Support/DayfoldPlanner'), resolve('.planner')].some(dir => inside(target, dir)))
    fail('只能恢复到新的隔离目录；不能使用原数据、默认数据目录或备份目录。')
  for (let parent = dirname(target); parent !== dirname(parent); parent = dirname(parent)) {
    if (existsSync(join(parent, 'planner.sqlite')) || existsSync(join(parent, 'credentials.json')))
      fail('隔离恢复目录不能位于现有数据目录之内。')
  }
  const previewToken = hash(json({ manifest: verified.manifestSha256, target, format: FORMAT }))
  return { ...verified.summary, targetDir: target, previewToken, requiresConfirmation: true, existingDataWillBeOverwritten: false }
}

export function restoreBackup({ bundleDir, targetDir, confirm = false, previewToken } = {}) {
  const preview = previewRestore({ bundleDir, targetDir })
  if (!confirm) return preview
  if (previewToken !== preview.previewToken) fail('请先查看恢复预览，再将当前 previewToken 与 --confirm 一起提交。')
  const verified = verifyBackup({ bundleDir })
  if (hash(json({ manifest: verified.manifestSha256, target: preview.targetDir, format: FORMAT })) !== previewToken)
    fail('确认期间备份清单发生变化；请重新预览。')
  let created = false
  let release
  try {
    mkdirSync(preview.targetDir, { mode: 0o700 }); created = true
    release = acquireBackupLease(preview.targetDir)
    copyInventory(join(verified.bundle, 'data'), preview.targetDir, verified.manifest)
    const actual = inventory(preview.targetDir, { privateMode: true })
    same(actual, { directories: verified.manifest.directories, files: verified.manifest.files }, '隔离恢复后的文件与备份不一致。')
    same(databaseMetadata(preview.targetDir, actual), verified.manifest.databases, '隔离恢复后的数据库检查失败。')
    return { ...preview, restored: true, requiresConfirmation: false }
  } catch (error) {
    if (created) rmSync(preview.targetDir, { recursive: true, force: true })
    throw error
  } finally { release?.() }
}
