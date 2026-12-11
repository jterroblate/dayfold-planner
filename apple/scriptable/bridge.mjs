import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  chmodSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultDataDir } from '../../server/db.mjs'
import { ensureExportState, exportAttempt, exportSuccess, exportFailure } from '../../server/sync-state.mjs'
import { acquireRuntimeLease } from '../../server/data-lease.mjs'

export const documents = join(
  homedir(),
  'Library/Mobile Documents/iCloud~dk~simonbs~Scriptable/Documents',
)
const digest = (value) => createHash('sha256').update(value).digest('hex')
const scriptName = '时序日程.js'
const feedName = 'dayfold-widget-v1.json'
const title = (item) => String(item.title).slice(0, 140)
const isTentativeTask = task => !['completed', 'cancelled'].includes(task.status)
  && (task.tags?.some(tag => ['待确认约课', '可约时间'].includes(tag)) ?? false)
const installedScript = (owner, source) => '// Dayfold owner: ' + owner +
  '\nconst dayfoldProducer = ' + JSON.stringify(owner) + '\n' + source
function scriptParts(script) {
  const lines = script.split('\n')
  if (lines[0]?.replace(/\r$/, '') !== '// Variables used by Scriptable.' ||
      lines[1]?.replace(/\r$/, '') !== '// These must be at the very top of the file. Do not edit.')
    return { header: '', body: script }
  const field = '(?:icon-color: [a-z0-9-]+|icon-glyph: [A-Za-z0-9:._-]+|always-run-in-app: (?:true|false)|share-sheet-inputs: (?:[a-z-]+(?:, [a-z-]+)*)?)'
  const metadata = new RegExp('^// ' + field + ';(?: ' + field + ';)*\\r?$')
  let end = 2
  while (metadata.test(lines[end] || '')) end++
  if (end === 2) return { header: '', body: script }
  while (lines[end] === '' || lines[end] === '\r') end++
  return { header: lines.slice(0, end).join('\n') + '\n', body: lines.slice(end).join('\n') }
}
function editorOrigin(dataDir) {
  const configured = process.env.PLANNER_PUBLIC_ORIGIN
  if (configured) {
    try {
      const url = new URL(configured)
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
          !/^https:\/\/[^/?#\\@\s]+\/?$/i.test(configured)) return null
      return url.origin
    } catch { return null }
  }
  try {
    const file = join(dataDir, 'iphone-web.json')
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 16384) return null
    const config = JSON.parse(readFileSync(file, 'utf8'))
    if (config.enabled !== true || typeof config.origin !== 'string') return null
    const url = new URL(config.origin)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/' || !/^https:\/\/[^/?#\\@\s]+\/?$/i.test(config.origin)) return null
    return url.origin
  } catch { return null }
}
function ownedText(file) {
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 1024 * 1024)
      throw Error('同名文件不属于时序，请保留原文件并更换其名称。')
    return readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    const placeholder = join(dirname(file), '.' + basename(file) + '.icloud')
    if (existsSync(placeholder))
      throw Error(
        '云盘中已有同名文件尚未下载。请在 Finder 将 Scriptable 文件夹设为保留下载，再重试。',
      )
    return null
  }
}
function writeAtomic(file, text) {
  const scratch = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(scratch, text, { flag: 'wx', mode: 0o600 })
    renameSync(scratch, file)
  } finally {
    try {
      unlinkSync(scratch)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
}
function scopedFiles(dir, allowMissing = false) {
  let ok = false
  try {
    ok = lstatSync(dir).isDirectory()
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    if (allowMissing) return null
  }
  if (!ok)
    throw Error(
      '尚未找到 iCloud 云盘的 Scriptable 文件夹。请在同一 Apple 账户的 iPhone 上打开一次 Scriptable 并启用 iCloud 云盘，待 Mac 完成同步后再试。',
    )
  return { script: join(dir, scriptName), feed: join(dir, feedName) }
}
// A dated lesson is represented by its actual scheduled sessions. Do not carry
// an old, still-todo lesson into today once all of its sessions are past. This
// is display-only: ordinary work, explicit deadlines, and in-progress tasks stay.
function endedCourseTasks(tasks, events, day, dayOf) {
  const lastSessionDay = new Map()
  for (const event of events) {
    if (!event.taskId) continue
    const last = dayOf(Date.parse(event.endAt) - 1)
    if (!lastSessionDay.has(event.taskId) || last > lastSessionDay.get(event.taskId))
      lastSessionDay.set(event.taskId, last)
  }
  return new Set(tasks.filter(task =>
    task.status === 'todo' && !task.dueAt &&
    task.tags?.includes('已确认课程') && !isTentativeTask(task) &&
    lastSessionDay.has(task.id) && lastSessionDay.get(task.id) < day,
  ).map(task => task.id))
}
function dateGroups(tasks, events, day, dayOf, now) {
  const endedCourses = endedCourseTasks(tasks, events, day, dayOf)
  const taskDates = tasks.map((task) => ({
    task,
    start: task.startAt && dayOf(task.startAt),
    due: task.dueAt && dayOf(task.dueAt),
  }))
  const status = new Map(tasks.map((t) => [t.id, t.status]))
  const tentative = new Set(tasks.filter(isTentativeTask).map(t => t.id))
  const intervals = events
    .map((event) => ({
      event,
      first: dayOf(event.startAt),
      last: dayOf(Date.parse(event.endAt) - 1),
    }))
    .sort((a, b) => Date.parse(a.event.startAt) - Date.parse(b.event.startAt))
  return Array.from({ length: 7 }, (_, offset) => {
    // The UTC arithmetic advances an ISO calendar label, independent of the local day's duration.
    const date = new Date(Date.parse(day + 'T12:00:00Z') + offset * 86400000)
      .toISOString()
      .slice(0, 10)
    const scheduled = intervals
      .filter((e) => e.first <= date && date <= e.last)
      .map((e) => e.event)
    const linked = new Set(scheduled.map((e) => e.taskId).filter(Boolean))
    const datedTasks = taskDates
      .filter(
        ({ task, start, due }) =>
          !linked.has(task.id) &&
          (start === date ||
            due === date ||
            (date === day &&
              !endedCourses.has(task.id) &&
              !['completed', 'cancelled'].includes(task.status) &&
              (!start || start < date) &&
              (start || (due && due < date) || task.status === 'in_progress'))),
      )
      .map(({ task, due, start }) => ({
        title: title(task),
        status: task.status,
        tentative: isTentativeTask(task),
        role:
          due === date
            ? 'due'
            : start === date
              ? 'start'
              : due && due < date
                ? 'overdue'
                : task.status === 'in_progress'
                  ? 'ongoing'
                  : 'started',
        at: due === date ? task.dueAt : start === date ? task.startAt : null,
      }))
      .sort(
        (a, b) =>
          (a.at ? Date.parse(a.at) : Infinity) -
          (b.at ? Date.parse(b.at) : Infinity),
      )
    const limit = offset < 2 ? 8 : 4
    const firstUpcoming =
      offset === 0
        ? scheduled.findIndex((e) => Date.parse(e.endAt) > now.valueOf())
        : 0
    const first = Math.max(
      0,
      Math.min(
        firstUpcoming < 0 ? scheduled.length : firstUpcoming,
        scheduled.length - limit,
      ),
    )
    return {
      day: date,
      taskCount: datedTasks.length,
      eventCount: scheduled.length,
      events: scheduled.slice(first, first + limit).map((e) => ({
        title: title(e),
        startAt: e.startAt,
        endAt: e.endAt,
        status: status.get(e.taskId) ?? null,
        ...(tentative.has(e.taskId) ? { tentative: true } : {}),
      })),
      tasks: datedTasks.slice(0, limit),
    }
  })
}
export function snapshot(tasks, events, settings, now, rangeDays = 1) {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: settings.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const dayOf = (instant) => formatter.format(new Date(instant))
  const stamp = now.toISOString(),
    zone = settings.timezone,
    day = dayOf(now)
  const active = tasks.filter(
    (t) => !['completed', 'cancelled'].includes(t.status),
  )
  const endedCourses = endedCourseTasks(tasks, events, day, dayOf)
  const overlaps = events.filter(
    (e) => dayOf(e.startAt) <= day && dayOf(Date.parse(e.endAt) - 1) >= day,
  )
  const assigned = new Set(overlaps.map((e) => e.taskId).filter(Boolean))
  const agenda = overlaps
    .filter((e) => Date.parse(e.endAt) > now.valueOf())
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
  const today = active.filter((t) => {
    if (assigned.has(t.id)) return true
    if (t.startAt) return dayOf(t.startAt) <= day &&
      !(dayOf(t.startAt) < day && endedCourses.has(t.id))
    return t.status === 'in_progress' || (t.dueAt && dayOf(t.dueAt) <= day)
  })
  const deadlines = active
    .filter((t) => t.dueAt)
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
  return {
    schema: 1,
    at: stamp,
    zone,
    day,
    taskCount: today.length,
    eventCount: overlaps.length,
    tasks: today
      .slice(0, 4)
      .map((t) => ({ title: title(t), status: t.status,
        tentative: isTentativeTask(t) })),
    events: agenda
      .slice(0, 4)
      .map((e) => ({ title: title(e), startAt: e.startAt, endAt: e.endAt,
        ...(tasks.some(t => t.id === e.taskId && isTentativeTask(t)) ? { tentative: true } : {}) })),
    deadlineCount: deadlines.length,
    deadlines: deadlines.slice(0, 6).map((t) => ({
      title: title(t),
      dueAt: t.dueAt,
      startAt: t.startAt || t.createdAt,
      progress: t.progress,
    })),
    ...(rangeDays === 7
      ? { days: dateGroups(tasks, events, day, dayOf, now) }
      : {}),
  }
}
export function widgetApiBase(value, port) {
  if (!value) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('本机服务端口无效。')
    return 'http://127.0.0.1:' + port + '/api/v1'
  }
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !/^https:\/\/[^/?#\\@\s]+\/api\/v1\/?$/i.test(value) ||
      !['/api/v1', '/api/v1/'].includes(url.pathname))
    throw Error('远程小组件接口必须是无凭据、参数及片段的 HTTPS /api/v1 地址。')
  return url.origin + '/api/v1'
}
async function fetchSnapshot(dataDir, port, rangeDays, { base } = {}) {
  base ??= widgetApiBase(process.env.PLANNER_WIDGET_API_URL, port)
  const token =
    process.env.PLANNER_WIDGET_TOKEN ||
    JSON.parse(readFileSync(join(dataDir, 'credentials.json'), 'utf8'))
      .widgetToken
  if (typeof token !== 'string' || !token)
    throw Error('无法取得本机小组件只读密钥，请先打开日程工作台。')
  async function get(route, optional = false) {
    // Remote HTTPS is opt-in; credentials never follow redirects or enter the feed.
    const res = await fetch(base + '/' + route, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (optional && res.status === 404) return null
    if (!res.ok) throw Error('本机日程服务暂不可读，请确认工作台已打开。')
    return res.json()
  }
  const workspace = await get('workspace', true)
  const [tasks, events, settings] = workspace
    ? [workspace.tasks, workspace.events, workspace.settings]
    : await Promise.all(['tasks', 'events', 'settings'].map(route => get(route)))
  if (!Array.isArray(tasks) || !Array.isArray(events) || !settings ||
      (workspace && (!Number.isSafeInteger(workspace.revision) || workspace.revision < 0)))
    throw Error('工作台摘要格式无效，请更新本机服务。')
  return { ...snapshot(tasks, events, settings, new Date(), rangeDays),
    ...(workspace ? { revision: workspace.revision, workspaceUpdatedAt: workspace.updatedAt } : {}) }
}
function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function isOurs(feed, id) {
  if (feed === null) return true
  try {
    return JSON.parse(feed).producer === id
  } catch {
    return false
  }
}
export async function run(
  mode,
  {
    dataDir = defaultDataDir,
    dir = documents,
    port = Number(process.env.PORT || process.env.PLANNER_PORT || 4173),
    fetchData = fetchSnapshot,
  } = {},
) {
  const selecting = mode === 'enable' || mode === 'enable-week'
  if (!selecting && !['sync', 'disable', 'status'].includes(mode))
    throw Error('命令应为 enable、enable-week、sync、disable 或 status。')
  const stateFile = join(dataDir, 'scriptable-sync.sqlite')
  const available = () => {
    try {
      scopedFiles(dir)
      return true
    } catch {
      return false
    }
  }
  if (!existsSync(stateFile) && !selecting)
    return { enabled: false, containerAvailable: available() }
  const release = acquireRuntimeLease(dataDir)
  let db, requestGeneration
  try {
    // The state contains a private last-good summary, including when the
    // caller supplies an existing directory with broader permissions.
    writeFileSync(stateFile, '', { flag: 'a', mode: 0o600 })
    chmodSync(stateFile, 0o600)
    db = new DatabaseSync(stateFile)
    db.exec(
      'PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS config (singleton INTEGER PRIMARY KEY, owner TEXT NOT NULL, enabled INTEGER NOT NULL, scriptHash TEXT, generation INTEGER NOT NULL)',
    )
    ensureExportState(db)
    inTransaction(db, () => {
      const columns = db.prepare('PRAGMA table_info(config)').all()
      if (!columns.some((column) => column.name === 'rangeDays'))
        db.exec(
          'ALTER TABLE config ADD COLUMN rangeDays INTEGER NOT NULL DEFAULT 1',
        )
      if (!columns.some((column) => column.name === 'pending'))
        db.exec(
          'ALTER TABLE config ADD COLUMN pending INTEGER NOT NULL DEFAULT 0',
        )
      for (const [name, type] of [
        ['sourceKey', 'TEXT'], ['sourceId', 'TEXT'], ['editorOrigin', 'TEXT'],
        ['syncGeneration', 'INTEGER NOT NULL DEFAULT 0'], ['lastFeed', 'TEXT'],
        ['resetPending', 'INTEGER NOT NULL DEFAULT 0'],
      ]) {
        if (!columns.some(column => column.name === name))
          db.exec('ALTER TABLE config ADD COLUMN ' + name + ' ' + type)
      }
    })
    db.prepare(
      'INSERT OR IGNORE INTO config(singleton,owner,enabled,scriptHash,generation) VALUES (1,?,0,NULL,0)',
    ).run(randomUUID())
    const state = () =>
      db.prepare('SELECT * FROM config WHERE singleton=1').get()
    const lastPublished = cloud => {
      let local
      try { local = JSON.parse(state().lastFeed) } catch {}
      if (!local || local.producer !== state().owner) return cloud
      if (Number.isSafeInteger(cloud?.syncGeneration) &&
          (cloud.syncGeneration > local.syncGeneration ||
            (cloud.syncGeneration === local.syncGeneration && cloud.sourceId === local.sourceId &&
              Number.isSafeInteger(cloud.revision) && cloud.revision > local.revision))) return cloud
      return local
    }
    // Only opaque identity and a monotonic publication counter enter iCloud.
    // The API address stays in this private configuration database.
    const publish = (file, data, last) => {
      const syncGeneration = Math.max(state().syncGeneration,
        Number.isSafeInteger(last?.syncGeneration) ? last.syncGeneration : 0) + 1
      if (!Number.isSafeInteger(syncGeneration)) throw Error('同步版本已超出有效范围，请重新配置同步。')
      const published = { ...data, syncGeneration }
      writeAtomic(file, JSON.stringify(published))
      db.prepare('UPDATE config SET syncGeneration=?,lastFeed=?').run(syncGeneration, JSON.stringify(published))
      return published
    }
    const finishReset = () => {
      const current = state(), { script, feed } = scopedFiles(dir)
      const scriptContent = ownedText(script), feedContent = ownedText(feed)
      const known = lastPublished(feedContent !== null && isOurs(feedContent, current.owner)
        ? JSON.parse(feedContent) : null)
      if (Number.isSafeInteger(known?.syncGeneration) && known.syncGeneration >= current.syncGeneration) {
        if (!Number.isSafeInteger(known.syncGeneration + 1)) throw Error('同步版本已超出有效范围，请重新配置同步。')
        db.prepare('UPDATE config SET syncGeneration=?').run(known.syncGeneration + 1)
      }
      if (feedContent !== null && isOurs(feedContent, current.owner)) unlinkSync(feed)
      const original = installedScript(current.owner,
        readFileSync(new URL('./Dayfold.js', import.meta.url), 'utf8'))
      if (scriptContent !== null &&
          (digest(scriptParts(scriptContent).body) === current.scriptHash || scriptParts(scriptContent).body === original))
        unlinkSync(script)
      // Explicit reset starts a new publisher, so even a phone whose cached
      // counter is ahead of both a restored Mac and iCloud can accept it.
      // Keep the hash so an unmodified generated script can still be safely
      // upgraded after a delayed iCloud download; genuine edits remain intact.
      db.prepare('UPDATE config SET owner=?,sourceKey=NULL,sourceId=NULL,lastFeed=NULL,resetPending=0')
        .run(randomUUID())
    }
    let previous = state()
    if (mode === 'status') {
      const containerAvailable = available()
      return {
        enabled: !!previous.enabled,
        rangeDays: previous.rangeDays,
        pending: !!previous.enabled && (!!previous.pending || !containerAvailable),
        containerAvailable,
      }
    }
    if (mode === 'sync' && !previous.enabled) return { enabled: false }
    if (mode === 'disable') {
      // Stop future jobs first, including a sync which has already started a request.
      inTransaction(db, () =>
        db.exec(
          'UPDATE config SET enabled=0,generation=generation+1,rangeDays=1,pending=0,sourceKey=NULL,sourceId=NULL,syncGeneration=syncGeneration+1,resetPending=1',
        ),
      )
      return inTransaction(db, () => {
        const current = state()
        if (current.enabled)
          return { enabled: true, message: '同步状态已变更，请重试关闭操作。' }
        if (!available())
          return {
            enabled: false,
            cleanupPending: true,
            message:
              '已停止同步。iCloud 文件夹不可用，请在它恢复后再次执行清理。',
          }
        finishReset()
        return {
          enabled: false,
          message: '已关闭同步并清理时序生成的文件。自行修改的脚本会保留。',
        }
      })
    }
    if (previous.resetPending && available()) {
      inTransaction(db, finishReset)
      previous = state()
    }
    const rangeDays =
      mode === 'enable-week' ? 7 : mode === 'enable' ? 1 : previous.rangeDays
    const base = widgetApiBase(process.env.PLANNER_WIDGET_API_URL, port)
    const origin = editorOrigin(dataDir)
    previous = inTransaction(db, () => {
      const current = state()
      if (current.sourceKey !== base || !current.sourceId) {
        // Fence an old source before starting the new request, not after it
        // returns. A lower revision in another database is not a stale read.
        db.prepare('UPDATE config SET sourceKey=?,sourceId=?,generation=generation+1,syncGeneration=syncGeneration+1')
          .run(base, randomUUID())
      }
      if (current.editorOrigin !== origin) {
        db.prepare('UPDATE config SET editorOrigin=?,generation=generation+1').run(origin)
      }
      if (selecting) {
        // A later choice revokes older in-flight requests. Keep the published
        // scope on a failed expansion; missing containers queue the choice.
        db.prepare(
          'UPDATE config SET generation=generation+1,rangeDays=CASE WHEN ?=1 THEN 1 ELSE rangeDays END',
        ).run(rangeDays)
      }
      return state()
    })
    requestGeneration = previous.generation
    const waitForContainer = () => {
      const current = state()
      if (
        current.generation !== previous.generation ||
        (mode === 'sync' && !current.enabled)
      )
        return {
          enabled: !!current.enabled,
          message: '同步设置已变更，请查看当前范围。',
        }
      // Save explicit consent locally without creating a container or publishing data.
      db.prepare('UPDATE config SET enabled=1,rangeDays=?,pending=1').run(rangeDays)
      return {
        enabled: true,
        rangeDays,
        pending: true,
        containerAvailable: false,
        message:
          '已保存' + (rangeDays === 7 ? '七日' : '今日') +
          '小组件设置，尚未同步。请在同一 Apple 账户的 iPhone 上打开 Scriptable 并启用 iCloud 云盘；文件夹就绪后，Mac 日程助手会自动同步。',
      }
    }
    const scoped = scopedFiles(dir, true)
    if (!scoped) return inTransaction(db, waitForContainer)
    // Revoke optional data and a removed/replaced editor link even if the
    // business API is offline. Preserve its original source identity and date.
    inTransaction(db, () => {
      if (state().generation !== requestGeneration) return
      const old = ownedText(scoped.feed)
      if (isOurs(old, previous.owner)) {
        // A late iCloud replica must not become the base for a revocation.
        // Retain the last successfully published summary privately on the Mac.
        const last = lastPublished(old === null ? null : JSON.parse(old))
        if (!last) return
        const reduced = { ...last, sourceId: last.sourceId || previous.sourceId }
        if (rangeDays === 1) delete reduced.days
        if (last.editorURL !== origin || last.sourceId !== previous.sourceId)
          delete reduced.editorURL
        if (JSON.stringify(reduced) !== old)
          publish(scoped.feed, reduced, last)
      }
    })
    const requestPublication = state().syncGeneration
    exportAttempt(db)
    const fresh = await fetchData(dataDir, port, rangeDays, { base })
    const source = readFileSync(
      new URL('./Dayfold.js', import.meta.url),
      'utf8',
    )
    return inTransaction(db, () => {
      const current = state()
      if (
        current.generation !== previous.generation ||
        current.sourceId !== previous.sourceId ||
        (mode === 'sync' && !current.enabled)
      )
        return {
          enabled: !!current.enabled,
          message: '同步设置已变更，请查看当前范围。',
        }
      exportAttempt(db, fresh?.revision)
      const target = scopedFiles(dir, true)
      if (!target) return waitForContainer()
      const old = ownedText(target.feed),
        oldScript = ownedText(target.script)
      if (!isOurs(old, current.owner))
        throw Error(
          'iCloud 中有其他工作台或用户的同名日程摘要，请先核对其来源。',
        )
      const installed = installedScript(current.owner, source)
      const hash = digest(installed)
      const parts = scriptParts(oldScript || '')
      const customized =
        oldScript !== null &&
        digest(parts.body) !== hash &&
        digest(parts.body) !== current.scriptHash &&
        digest(oldScript) !== current.scriptHash
      if (
        customized &&
        !(
          current.scriptHash &&
          oldScript
            .slice(0, 1000)
            .includes('// Dayfold owner: ' + current.owner)
        )
      )
        throw Error(
          'iCloud 中的「时序日程」脚本已有不同内容。请将已有脚本改名后再启用。',
        )
      const updatedScript = parts.header + installed
      if (!customized && oldScript !== updatedScript)
        writeAtomic(target.script, updatedScript)
      const data = { ...fresh, producer: current.owner, sourceId: current.sourceId }
      // Only the explicitly enabled public origin travels to iCloud, never credentials.
      if (origin) data.editorURL = origin
      else delete data.editorURL
      if (rangeDays === 1) delete data.days
      // Unchanged views carry a heartbeat every 15 min while the Mac is awake.
      const last = lastPublished(old === null ? null : JSON.parse(old))
      let published = last
      const sameSource = last?.sourceId === current.sourceId
      const knownRevision = sameSource && Number.isSafeInteger(last?.revision)
      const versioned = knownRevision && Number.isSafeInteger(fresh.revision)
      const olderRevision = knownRevision && (!versioned || fresh.revision < last.revision)
      const newerRevision = versioned && fresh.revision > last.revision
      const olderDate = sameSource && !newerRevision && Date.parse(fresh.at) < Date.parse(last.at)
      if (
        !olderRevision && (!last ||
        !sameSource || newerRevision ||
        (Date.parse(fresh.at) >= Date.parse(last.at) &&
          (selecting || Date.parse(fresh.at) - Date.parse(last.at) >= 15 * 60000 ||
            JSON.stringify({ ...last, at: fresh.at, syncGeneration: undefined }) !== JSON.stringify(data))))
      ) {
        published = publish(target.feed, data, last)
      }
      exportSuccess(db, published)
      const scopePending = rangeDays === 7 && (!Array.isArray(published?.days) || published.days.length !== 7)
      // An old concurrent response is harmless once another request has
      // already published a newer view. Sequential rollback still stays pending.
      const staleRead = (olderRevision || olderDate) && current.syncGeneration <= requestPublication
      const pending = staleRead || scopePending
      db.prepare(
        'UPDATE config SET enabled=1,rangeDays=?,scriptHash=?,pending=?,generation=generation+?',
      ).run(
        rangeDays,
        customized ? current.scriptHash : hash,
        pending ? 1 : 0,
        selecting ? 1 : 0,
      )
      return {
        enabled: true,
        rangeDays,
        pending,
        message:
          (staleRead ? '读到较旧或未知的工作台版本，已保留原摘要，等待重新读取；如已恢复旧备份，请先关闭同步再重新开启。' :
            scopePending ? '已保存七日选择，工作台刚有更新，正在等待完整摘要。' :
            rangeDays === 7 ? '已同步今天起七天的摘要。' : '已同步今日摘要。') +
          '请在 iPhone 添加 Scriptable 小组件并选择「时序日程」。',
      }
    })
  } catch (error) {
    try {
      // A revoked request must not overwrite diagnostics for the new source.
      if (requestGeneration === undefined ||
          db.prepare('SELECT generation FROM config WHERE singleton=1').get()?.generation === requestGeneration)
        exportFailure(db)
    } catch {}
    throw error
  } finally {
    try { db?.close() } finally { release() }
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const result = await run(process.argv[2])
    if (process.argv[2] !== 'sync')
      console.log(
        process.argv[2] === 'status'
          ? JSON.stringify(result)
          : result.message || '已关闭。',
      )
  } catch (e) {
    console.error(
      e.code === 'ENOENT'
        ? '无法读取本机文件，请先启动日程工作台。'
        : e.message === 'fetch failed'
          ? '本机日程服务暂未启动，请稍后再试。'
          : e.message,
    )
    process.exitCode = 1
  }
}
