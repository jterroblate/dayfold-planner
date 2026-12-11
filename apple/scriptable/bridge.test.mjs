import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import {
  mkdtemp,
  chmod,
  mkdir,
  rename,
  rm,
  readFile,
  readdir,
  writeFile,
  stat,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, snapshot } from './bridge.mjs'

const now = new Date('2030-01-09T15:00:00Z')
const rawTasks = [
  {
    title: '课程设计',
    status: 'todo',
    description: 'confidential notes',
    dueAt: '2030-01-10T16:00:00Z',
    createdAt: '2030-01-08T10:00:00Z',
    progress: 40,
  },
]
const rawEvents = [
  {
    title: '整理讲义',
    taskId: null,
    startAt: '2030-01-09T15:30:00Z',
    endAt: '2030-01-09T17:30:00Z',
  },
]
const settings = { timezone: 'Asia/Shanghai' }
test('今日摘要只收录今天要处理的任务，保留进行中状态及跨日日程归属', () => {
  const task = (id, extra = {}) => ({ id, title: id, status: 'todo', ...extra })
  const tasks = [
    task('收件箱'),
    task('明天开始', { startAt: '2030-01-09T16:00:00Z' }),
    task('未来截止', { dueAt: '2030-01-10T16:00:00Z' }),
    task('进行中', { status: 'in_progress' }),
    task('今天截止', { dueAt: '2030-01-09T15:59:59Z' }),
    task('逾期', { dueAt: '2030-01-08T01:00:00Z' }),
    task('关联跨日'),
    task('已完成', { status: 'completed', dueAt: '2030-01-08T01:00:00Z' }),
    task('已取消', { status: 'cancelled', startAt: '2030-01-08T00:00:00Z' }),
  ]
  const events = [{ ...rawEvents[0], taskId: '关联跨日' }]
  const feed = snapshot(tasks, events, settings, now)
  assert.deepEqual(
    feed.tasks.map((t) => t.title),
    ['进行中', '今天截止', '逾期', '关联跨日'],
  )
  assert.equal(feed.tasks[0].status, 'in_progress')
  assert.equal(feed.taskCount, 4)
})
async function fixture(t, fetchData) {
  const root = await mkdtemp(join(tmpdir(), 'dayfold-widget-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'mock drive'),
    dataDir = join(root, 'data')
  await mkdir(dataDir)
  const opts = { dataDir, dir, ...(fetchData ? { fetchData } : {}) }
  return { root, dir, dataDir, opts, mode: (n) => run(n, opts) }
}
test('仅明确开启后写入真实应用容器，关闭并保留用户已有文件', async (t) => {
  const f = await fixture(t, async () =>
    snapshot(rawTasks, rawEvents, settings, now),
  )
  assert.deepEqual(await f.mode('status'), {
    enabled: false,
    containerAvailable: false,
  })
  await f.mode('sync')
  assert.deepEqual(await readdir(f.dataDir), [])
  assert.equal((await f.mode('enable')).pending, true)
  await mkdir(f.dir)
  await writeFile(join(f.dir, '个人脚本.js'), '// user')
  await f.mode('enable')
  let feed = JSON.parse(
    await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'),
  )
  assert.equal(feed.deadlines[0].title, '课程设计')
  assert.equal(feed.events[0].title, '整理讲义')
  assert.equal(feed.day, '2030-01-09')
  assert.ok(!JSON.stringify(feed).includes('confidential'))
  assert.deepEqual((await f.mode('status')).enabled, true)
  await writeFile(join(f.dir, '时序日程.js'), '// personal edits')
  await assert.rejects(f.mode('sync'), /不同内容/)
  await f.mode('disable')
  assert.deepEqual(
    (await readdir(f.dir)).sort(),
    ['个人脚本.js', '时序日程.js'].sort(),
  )
  await f.mode('sync')
  assert.equal((await f.mode('status')).enabled, false)
})
test('缺少容器时保存今日或七日设置，不取数据不造目录，恢复后自动同步', async (t) => {
  for (const rangeDays of [1, 7]) {
    const fetched = []
    const f = await fixture(t, async (_dir, _port, days) => {
      fetched.push(days)
      return snapshot(rawTasks, rawEvents, settings, now, days)
    })
    const { message, ...pending } = await f.mode(rangeDays === 7 ? 'enable-week' : 'enable')
    assert.deepEqual(pending, {
      enabled: true, rangeDays, pending: true, containerAvailable: false,
    })
    assert.match(message, /已保存.*尚未同步.*iPhone.*Scriptable.*自动同步/)
    assert.deepEqual(await f.mode('status'), {
      enabled: true, rangeDays, pending: true, containerAvailable: false,
    })
    assert.equal((await f.mode('sync')).pending, true)
    assert.deepEqual(fetched, [])
    // The local process lease may exist beside data; no iCloud container is fabricated.
    assert.deepEqual((await readdir(f.root)).filter(name => !/^\.dayfold-lease-[a-f0-9]{24}$/.test(name)), ['data'])
    await mkdir(f.dir)
    assert.deepEqual(await f.mode('status'), {
      enabled: true, rangeDays, pending: true, containerAvailable: true,
    })
    assert.equal((await f.mode('sync')).pending, false)
    assert.deepEqual(fetched, [rangeDays])
    assert.deepEqual((await readdir(f.dir)).sort(), ['dayfold-widget-v1.json', '时序日程.js'])
    const feed = JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
    assert.equal(feed.days?.length, rangeDays === 7 ? 7 : undefined)
    assert.equal((await f.mode('status')).pending, false)
  }
})
test('取消等待中的配置后，容器出现也不能自动生成文件', async (t) => {
  let fetched = false
  const f = await fixture(t, async () => { fetched = true; throw Error('不应读取数据') })
  await f.mode('enable-week')
  assert.equal((await f.mode('disable')).enabled, false)
  assert.equal((await f.mode('status')).pending, false)
  await mkdir(f.dir)
  assert.deepEqual(await f.mode('sync'), { enabled: false })
  assert.deepEqual(await readdir(f.dir), [])
  assert.equal(fetched, false)
})
test('只同步明确启用的HTTPS编辑origin，拒绝凭据和路径且关闭后撤回链接', async (t) => {
  const f = await fixture(t, async () => ({
    ...snapshot(rawTasks, rawEvents, settings, now, 7),
    editorURL: 'https://untrusted.example',
  }))
  await mkdir(f.dir)
  const file = join(f.dataDir, 'iphone-web.json')
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  await f.mode('enable-week')
  assert.equal((await read()).editorURL, undefined)
  for (const config of [
    { enabled: false, origin: 'https://planner.example' },
    { enabled: 'true', origin: 'https://planner.example' },
    { enabled: true, origin: 'http://planner.example' },
    { enabled: true, origin: 'https://user:password@planner.example' },
    { enabled: true, origin: 'https://planner.example?token=secret' },
    { enabled: true, origin: 'https://planner.example#secret' },
    { enabled: true, origin: 'https://planner.example/editor' },
    { enabled: true, origin: 'https://planner.example/../' },
  ]) {
    await writeFile(file, JSON.stringify(config))
    await f.mode('sync')
    assert.equal((await read()).editorURL, undefined)
  }
  for (const origin of ['https://phone.ngrok-free.dev/', 'https://planner-test.invalid:4175', 'https://203.0.113.20:4175', 'https://planner.example:443']) {
    await writeFile(file, JSON.stringify({ enabled: true, origin, token: 'must-stay-local' }))
    await f.mode('sync')
    assert.equal((await read()).editorURL, new URL(origin).origin)
    assert.ok(!JSON.stringify(await read()).includes('must-stay-local'))
  }
  await writeFile(file, JSON.stringify({ enabled: false, origin: 'https://phone.ngrok-free.dev' }))
  await f.mode('sync')
  assert.equal((await read()).editorURL, undefined)
})
test('仅Scriptable元数据头变化仍可升级，保留元数据和真正自定义代码', async (t) => {
  for (const glyph of ['calendar-alt', 'sf:wand.and.stars']) {
  const f = await fixture(t, async () => snapshot(rawTasks, rawEvents, settings, now))
  await mkdir(f.dir)
  await f.mode('enable')
  const file = join(f.dir, '时序日程.js')
  const installed = await readFile(file, 'utf8')
  const owner = installed.split('\n')[0]
  const oldGenerated = owner + '\n// prior generated version\n'
  const header = '// Variables used by Scriptable.\n// These must be at the very top of the file. Do not edit.\n// icon-color: deep-green; icon-glyph: ' + glyph + ';\n\n'
  const db = new DatabaseSync(join(f.dataDir, 'scriptable-sync.sqlite'))
  db.prepare('UPDATE config SET scriptHash=?').run(createHash('sha256').update(oldGenerated).digest('hex'))
  db.close()
  await writeFile(file, header + oldGenerated)
  await f.mode('sync')
  assert.equal(await readFile(file, 'utf8'), header + installed)
  const customized = header + installed + '\n// personal customization\n'
  await writeFile(file, customized)
  await f.mode('sync')
  assert.equal(await readFile(file, 'utf8'), customized)
  await f.mode('disable')
  assert.equal(await readFile(file, 'utf8'), customized)
  await writeFile(file, header + installed)
  await f.mode('enable')
  await f.mode('disable')
  assert.deepEqual(await readdir(f.dir), [])
  }
})
test('容器暂失时缩小授权会撤销旧七日请求，恢复后只同步今日', async (t) => {
  const fetched = []
  const f = await fixture(t, async (_dir, _port, days) => {
    fetched.push(days)
    return snapshot(rawTasks, rawEvents, settings, now, days)
  })
  await mkdir(f.dir)
  await f.mode('enable-week')
  let resume
  const oldSync = run('sync', {
    ...f.opts,
    fetchData: (_dir, _port, days) => new Promise((resolve) => {
      resume = () => resolve(snapshot(rawTasks, rawEvents, settings, now, days))
    }),
  })
  const hidden = join(f.root, 'unavailable drive')
  await rename(f.dir, hidden)
  const changed = await f.mode('enable')
  assert.equal(changed.pending, true)
  assert.equal(changed.rangeDays, 1)
  assert.deepEqual(fetched, [7])
  resume()
  await oldSync
  assert.equal((await f.mode('status')).rangeDays, 1)
  await rename(hidden, f.dir)
  await f.mode('sync')
  assert.deepEqual(fetched, [7, 1])
  const feed = JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  assert.equal(feed.days, undefined)
  assert.equal((await f.mode('status')).pending, false)
})
test('关闭后正在等待本机接口的旧同步不能重新生成文件', async (t) => {
  const data = snapshot(rawTasks, rawEvents, settings, now)
  const f = await fixture(t, async () => data)
  await mkdir(f.dir)
  await f.mode('enable')
  let resume
  const waiting = run('sync', {
    ...f.opts,
    fetchData: () =>
      new Promise((resolve) => {
        resume = resolve
      }),
  })
  await f.mode('disable')
  resume(data)
  await waiting
  assert.deepEqual(await readdir(f.dir), [])
})
test('使用本机只读令牌读取三个 REST 入口且摘要无密钥', async (t) => {
  const token = 'test-only-redacted-x'
  const f = await fixture(t)
  await mkdir(f.dir)
  await writeFile(
    join(f.dataDir, 'credentials.json'),
    JSON.stringify({ widgetToken: token }),
  )
  const hits = []
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403)
      res.end()
      return
    }
    hits.push(req.url)
    if (req.url === '/api/v1/workspace') {
      res.writeHead(404)
      res.end('{}')
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify(
        {
          '/api/v1/tasks': rawTasks,
          '/api/v1/events': rawEvents,
          '/api/v1/settings': settings,
        }[req.url],
      ),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  f.opts.port = server.address().port
  await f.mode('enable')
  assert.deepEqual(hits.sort(), [
    '/api/v1/events',
    '/api/v1/settings',
    '/api/v1/tasks',
    '/api/v1/workspace',
  ])
  for (const file of await readdir(f.dir))
    assert.ok(!(await readFile(join(f.dir, file), 'utf8')).includes(token))
  await f.mode('disable')
  assert.deepEqual(await readdir(f.dir), [])
})
test('旧安装维持今日范围，七日需单独开启，缩回今日时撤销并发与离线写入', async (t) => {
  const f = await fixture(t, async (_dir, _port, days) =>
    snapshot(rawTasks, rawEvents, settings, now, days),
  )
  await mkdir(f.dir)
  const db = new DatabaseSync(join(f.dataDir, 'scriptable-sync.sqlite'))
  db.exec(
    "CREATE TABLE config(singleton INTEGER PRIMARY KEY,owner TEXT,enabled INTEGER,scriptHash TEXT,generation INTEGER);INSERT INTO config VALUES (1,'fixture',1,NULL,0)",
  )
  db.close()
  const read = async () =>
    JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  await f.mode('sync')
  assert.equal((await f.mode('status')).rangeDays, 1)
  assert.equal((await read()).days, undefined)
  await f.mode('enable-week')
  assert.equal((await f.mode('status')).rangeDays, 7)
  assert.equal((await read()).days.length, 7)
  let resume
  const pending = run('sync', {
    ...f.opts,
    fetchData: (_dir, _port, days) =>
      new Promise((resolve) => {
        resume = () =>
          resolve(snapshot(rawTasks, rawEvents, settings, now, days))
      }),
  })
  await assert.rejects(
    run('enable', {
      ...f.opts,
      fetchData: async () => {
        throw Error('offline')
      },
    }),
    /offline/,
  )
  resume()
  await pending
  assert.equal((await read()).days, undefined)
  assert.equal((await f.mode('status')).rangeDays, 1)
  await f.mode('sync')
  assert.equal((await read()).days, undefined)
  await f.mode('enable-week')
  await f.mode('disable')
  assert.deepEqual(await readdir(f.dir), [])
})

test('七日摘要以本地日期归属、排除午夜右端、匹配开始/截止、去重并保留真实状态', () => {
  const task = (id, status, extra = {}) => ({
    id,
    title: id,
    status,
    description: 'private-notes',
    project: 'private-project',
    ...extra,
  })
  const zone = { timezone: 'America/New_York' },
    base = new Date('2030-03-09T22:00:00Z')
  const tasks = [
    task('跨夜关联', 'completed', { dueAt: '2030-03-10T05:30:00Z' }),
    task('双日期', 'cancelled', {
      startAt: '2030-03-10T14:00:00Z',
      dueAt: '2030-03-11T04:00:00Z',
    }),
    task('下周开始', 'in_progress', { startAt: '2030-03-12T04:00:00Z' }),
    task('未归期', 'in_progress'),
    task('昨晚截止', 'todo', { dueAt: '2030-03-09T04:00:00Z' }),
    task('已经开始', 'todo', { startAt: '2030-03-08T17:00:00Z' }),
    task('收件箱', 'todo'),
  ]
  const events = [
    {
      title: '跨夜讲稿',
      taskId: '跨夜关联',
      startAt: '2030-03-10T03:30:00Z',
      endAt: '2030-03-10T06:00:00Z',
    },
    {
      title: '过零点前结束',
      startAt: '2030-03-10T03:00:00Z',
      endAt: '2030-03-10T05:00:00Z',
    },
    {
      title: '夏令时后早课',
      startAt: '2030-03-11T04:00:00Z',
      endAt: '2030-03-11T05:00:00Z',
    },
  ]
  const [sat, sun, mon, tue] = snapshot(tasks, events, zone, base, 7).days
  assert.deepEqual(
    [sat, sun, mon, tue].map((g) => g.day),
    ['2030-03-09', '2030-03-10', '2030-03-11', '2030-03-12'],
  )
  assert.deepEqual(
    sat.events.map((e) => e.title),
    ['过零点前结束', '跨夜讲稿'],
  )
  assert.deepEqual(
    sun.events.map((e) => [e.title, e.status]),
    [['跨夜讲稿', 'completed']],
  )
  assert.deepEqual(sat.tasks.map((t) => t.role).sort(), [
    'ongoing',
    'overdue',
    'started',
  ])
  assert.deepEqual(
    sun.tasks.map((t) => [t.title, t.role, t.status]),
    [['双日期', 'start', 'cancelled']],
  )
  assert.deepEqual(
    mon.tasks.map((t) => [t.title, t.role]),
    [['双日期', 'due']],
  )
  assert.deepEqual(
    tue.tasks.map((t) => t.title),
    ['下周开始'],
  )
  const summary = JSON.stringify(snapshot(tasks, events, zone, base, 7).days)
  for (const secret of [
    'private-notes',
    'private-project',
    'taskId',
    '下周开始的内部ID',
    '收件箱',
  ])
    assert.ok(!summary.includes(secret))
})

test('旧确认课程不延续为今日已开始，普通工作、待确认、截止和未来关联时段仍保留', () => {
  const at = new Date('2030-01-10T01:00:00Z')
  const course = (id, extra = {}) => ({ id, title: id, status: 'todo',
    startAt: '2030-01-09T13:00:00Z', dueAt: null, tags: ['已确认课程'], ...extra })
  const tasks = [
    course('旧课'), course('普通工作', { tags: [] }),
    course('继续跟进', { status: 'in_progress' }),
    course('待确认', { tags: ['已确认课程', '待确认约课'] }),
    course('同名独立任务'), course('还有未来课'),
    course('今日截止', { dueAt: '2030-01-10T08:00:00Z' }),
    course('以后截止', { dueAt: '2030-01-20T08:00:00Z' }),
  ]
  const events = tasks.filter(task => task.id !== '同名独立任务').map(task => ({
    taskId: task.id, title: task.title,
    startAt: '2030-01-09T13:00:00Z', endAt: '2030-01-09T14:00:00Z',
  }))
  events.push({ taskId: '还有未来课', title: '还有未来课', startAt: '2030-01-11T13:00:00Z', endAt: '2030-01-11T14:00:00Z' })
  const before = structuredClone({ tasks, events })
  const feed = snapshot(tasks, events, settings, at, 7)
  assert.equal(feed.days[0].taskCount, 7)
  assert.deepEqual(feed.days[0].tasks.map(task => task.title).sort(), tasks.slice(1).map(task => task.title).sort())
  assert.equal(feed.days[0].tasks.find(task => task.title === '继续跟进').role, 'ongoing')
  assert.equal(feed.days[0].tasks.find(task => task.title === '今日截止').role, 'due')
  assert.equal(feed.taskCount, 7)
  assert.ok(!feed.tasks.some(task => task.title === '旧课'))
  assert.deepEqual(feed.deadlines.map(task => task.title), ['今日截止', '以后截止'])
  assert.deepEqual({ tasks, events }, before)
})

test('课程延续以工作台午夜边界判断，显式开始日期与跨日事件不被隐藏', () => {
  const tasks = ['午夜结束', '跨日课程', '今天明确开始'].map(id => ({
    id, title: id, status: 'todo', tags: ['已确认课程'],
    startAt: id === '今天明确开始' ? '2030-01-10T00:00:00Z' : '2030-01-09T14:00:00Z',
  }))
  const events = tasks.map(task => ({ taskId: task.id, title: task.title,
    startAt: '2030-01-09T14:00:00Z', endAt: task.id === '跨日课程' ? '2030-01-09T17:00:00Z' : '2030-01-09T16:00:00Z' }))
  const feed = snapshot(tasks, events, settings, new Date('2030-01-10T01:00:00Z'), 7)
  assert.deepEqual(feed.days[0].events.map(event => event.title), ['跨日课程'])
  assert.deepEqual(feed.days[0].tasks.map(task => task.title), ['今天明确开始'])
  assert.equal(feed.taskCount, 2)
})

test('今明摘要保留八条日程和任务，后续日期维持四条且保留完整数量', () => {
  const tasks = [], events = []
  for (const day of [10, 11, 12]) for (let index = 0; index < 10; index++) {
    const startAt = '2030-01-' + day + 'T' + String(index).padStart(2, '0') + ':00:00+08:00'
    tasks.push({ id: 'task-' + day + '-' + index, title: '任务 ' + day + '-' + index, status: 'todo', startAt })
    events.push({ title: '日程 ' + day + '-' + index, startAt, endAt: new Date(Date.parse(startAt) + 1800000).toISOString() })
  }
  const feed = snapshot(tasks, events, settings, new Date('2030-01-10T01:00:00Z'), 7)
  assert.deepEqual(feed.days.slice(0, 3).map(day => [day.events.length, day.tasks.length]), [[8, 8], [8, 8], [4, 4]])
  assert.ok(feed.days.slice(0, 3).every(day => day.eventCount === 10 && day.taskCount === 10))
  assert.ok(!JSON.stringify(feed).includes('task-10-0'))
})

async function render(feed, param = 'today', family = 'medium', opts = {}) {
  const source = await readFile(
    new URL('./Dayfold.js', import.meta.url),
    'utf8',
  )
  const texts = [],
    urls = [],
    rects = [],
    colors = [],
    details = []
  let completed = false,
    tableShown = false,
    tree, previewFamily
  class Widget {
    constructor(kind = 'stack') {
      this.kind = kind; this.children = []; this.layout = 'vertical'
      if (!opts.missingPreviewFamilies?.includes('extraLarge'))
        this.presentExtraLarge = async () => { previewFamily = 'extraLarge' }
      if (!opts.missingPreviewFamilies?.includes('extraLargePortrait'))
        this.presentExtraLargePortrait = async () => { previewFamily = 'extraLargePortrait' }
      if (opts.refreshAPI !== 'legacy') {
        if (opts.refreshAPI !== 'refreshOnly') this.setAction = (label, options) => {
          if (opts.controlError) throw Error('unsupported control')
          this.action = { label, ...options }
        }
        this.addRefreshButton = title => {
          if (opts.controlError) throw Error('unsupported control')
          this.children.push({ kind: 'refresh-button', title })
        }
      }
    }
    setPadding(...values) { this.padding = values }
    addSpacer(length) { this.children.push({ kind: 'spacer', length }) }
    layoutVertically() { this.layout = 'vertical' }
    layoutHorizontally() { this.layout = 'horizontal' }
    centerAlignContent() { this.alignment = 'center' }
    topAlignContent() { this.alignment = 'start' }
    bottomAlignContent() { this.alignment = 'end' }
    leftAlignText() {}
    rightAlignText() {}
    centerAlignText() {}
    addStack() {
      const child = new Widget()
      this.children.push(child)
      return child
    }
    addText(t) {
      texts.push(t)
      const child = new Widget('text')
      child.text = t
      this.children.push(child)
      return child
    }
    set url(value) {
      urls.push(value)
      this.link = value
    }
    addImage() {
      const child = { kind: 'image', leftAlignImage() {} }
      this.children.push(child)
      return child
    }
    async presentMedium() { previewFamily = 'medium' }
    async presentSmall() { previewFamily = 'small' }
    async presentLarge() { previewFamily = 'large' }
  }
  class Color {
    constructor(hex, alpha = 1) {
      this.hex = hex
      this.alpha = alpha
    }
    static dynamic(light, dark) {
      colors.push([light.hex, dark.hex])
      return opts.appearance === 'dark' ? dark : light
    }
  }
  class Drawing {
    setFillColor() {}
    fillRect(rect) {
      rects.push(rect.width)
    }
    getImage() {
      return {}
    }
  }
  class Rectangle {
    constructor(x, y, width) {
      this.width = width
    }
  }
  class Table {
    addRow() {}
    async present() {
      tableShown = true
    }
  }
  class TableRow {
    addText(title, subtitle) {
      details.push([title, subtitle])
      return {}
    }
  }
  const Clock = class extends Date {
    static now() {
      return (opts.at || now).valueOf()
    }
  }
  const localFiles = opts.localFiles || new Map()
  const cacheWrites = []
  const device = { systemVersion: () => opts.systemVersion || '17.0' }
  // Missing screenSize remains the default, so older runtimes exercise fallback.
  if (Object.hasOwn(opts, 'screenSize')) device.screenSize = () =>
    typeof opts.screenSize === 'function' ? opts.screenSize() : opts.screenSize
  const globals = {
    dayfoldProducer: opts.producer,
    ListWidget: Widget,
    config: { runsInWidget: opts.runsInWidget ?? !opts.query, widgetFamily: family },
    args: { widgetParameter: param, queryParameters: opts.query, widgetAction: opts.widgetAction },
    URLScheme: {
      forRunningScript: () => 'scriptable:///run/example?source=test',
    },
    Color,
    Font: {
      systemFont(size) { return { size, weight: 'regular' } },
      mediumSystemFont(size) { return { size, weight: 'medium' } },
      boldSystemFont(size) { return { size, weight: 'bold' } },
      monospacedDigitSystemFont(size) { return { size, weight: 'regular', digits: 'monospaced' } },
      semiboldSystemFont(size) { return { size, weight: 'semibold' } },
    },
    Date: Clock,
    Device: device,
    UITable: Table,
    UITableRow: TableRow,
    FileManager: {
      iCloud: () => ({
        documentsDirectory: () => '',
        joinPath: (_, name) => name,
        fileExists: () => opts.exists ?? (Object.hasOwn(opts, 'cloudText') || !!feed),
        downloadFileFromiCloud: async () => {
          if (opts.offline) throw Error('offline')
        },
        isFileDownloaded: () => opts.downloaded !== false,
        readString: () => {
          if (opts.readError) throw Error('cloud read failed')
          return Object.hasOwn(opts, 'cloudText') ? opts.cloudText : JSON.stringify(feed)
        },
      }),
      local: () => ({
        libraryDirectory: () => '/local',
        joinPath: (dir, name) => dir + '/' + name,
        fileExists: path => localFiles.has(path),
        readString: path => localFiles.get(path) ?? null,
        writeString: (path, raw) => {
          if (opts.cacheWriteError) throw Error('local storage full')
          localFiles.set(path, raw)
          cacheWrites.push(raw)
        },
        remove: path => localFiles.delete(path),
      }),
    },
    DrawContext: Drawing,
    Size: class { constructor(width, height) { this.width = width; this.height = height } },
    Rect: Rectangle,
    Script: {
      setWidget(value) { tree = value },
      complete() {
        completed = true
      },
    },
  }
  const runner = new Function(
    ...Object.keys(globals),
    'return (async()=>{' + source + '\nreturn { canvas: typeof canvas === "object" ? { ...canvas } : undefined, family: typeof family === "string" ? family : null };})()',
  )
  const { canvas, family: effectiveFamily } = await runner(...Object.values(globals))
  assert.ok(completed)
  assert.ok(colors.length >= 5 && colors.every(([light, dark]) => light !== dark), '各语义颜色保留系统浅深色适配')
  return { texts, urls, rects, details, tableShown, tree, localFiles, cacheWrites, previewFamily, colors, canvas, effectiveFamily }
}

test('聚合入口单次读取同版工作台，摘要携带可核对版本且旧摘要继续兼容', async t => {
  const f = await fixture(t)
  await mkdir(f.dir)
  const token = 'temporary-local-widget-token'
  await writeFile(join(f.dataDir, 'credentials.json'), JSON.stringify({ widgetToken: token }))
  const hits = []
  const server = createServer((req, res) => {
    hits.push(req.url)
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ revision: 42, updatedAt: now.toISOString(), tasks: rawTasks, events: rawEvents, settings }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  f.opts.port = server.address().port
  await f.mode('enable-week')
  const feed = JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  assert.deepEqual(hits, ['/api/v1/workspace'])
  assert.equal(feed.revision, 42)
  assert.equal(feed.workspaceUpdatedAt, now.toISOString())
  assert.ok(!JSON.stringify(feed).includes(token))
  const shown = await render(feed)
  assert.ok(shown.texts.some(text => /^(更新 |待同步 · )/.test(text)))
  assert.ok(!shown.texts.some(text => /\bv42\b/.test(text)), '技术版本留在摘要与诊断，不占主屏页脚')
  const cached = await render(null, 'today', 'medium', { cloudText: null, localFiles: shown.localFiles })
  assert.ok(cached.texts.some(text => text.startsWith('缓存 · ')))
  assert.equal(JSON.parse([...cached.localFiles.values()][0]).revision, 42, '隐藏页脚版本不丢弃缓存中的同步版本')
})

test('刷新控件在各尺寸及截止视图原地重跑，保留日期网页入口且错误态可重试', async () => {
  const feed = { ...snapshot(rawTasks, rawEvents, settings, now, 7), editorURL: 'https://planner.example' }
  for (const family of ['small', 'medium', 'large']) for (const param of ['today', 'deadline']) {
    const view = await render(feed, param, family)
    const controls = descendants(view.tree).filter(node => node.action?.id === 'dayfold-refresh')
    assert.equal(controls.length, 1)
    assert.equal(controls[0].link, undefined)
    assert.ok(view.texts.includes('↻ 刷新'))
    assert.ok(view.urls.some(url => url.startsWith(feed.editorURL)))
    assert.equal(view.urls.some(url => url.startsWith('scriptable:')), false)
  }
  const updated = structuredClone(feed)
  updated.days[0].events[0].title = '刷新后新日程'
  const rerun = await render(updated, 'today', 'large', { widgetAction: { id: 'dayfold-refresh' } })
  assert.ok(rerun.texts.includes('刷新后新日程'))
  const error = await render(null, 'today', 'large', { cloudText: null })
  assert.ok(error.texts.includes('等待数据'))
  assert.equal(descendants(error.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
  const refreshOnly = await render(feed, 'today', 'large', { refreshAPI: 'refreshOnly' })
  assert.equal(descendants(refreshOnly.tree).filter(node => node.kind === 'refresh-button').length, 1)
})

test('旧版刷新明确打开App并保留原参数和预览尺寸；小号保留唯一网页目标', async () => {
  const feed = { ...snapshot(rawTasks, rawEvents, settings, now, 7), editorURL: 'https://planner.example' }
  for (const family of ['medium', 'large']) for (const param of ['deadline', 'tomorrow', '+2']) {
    const legacy = await render(feed, param, family, { refreshAPI: 'legacy' })
    assert.ok(legacy.texts.includes('打开刷新'))
    const link = legacy.urls.find(url => url.startsWith('scriptable:'))
    assert.ok(link)
    const query = Object.fromEntries(new URL(link).searchParams)
    assert.equal(query.widgetParameter, param)
    assert.equal(query.family, family)
    const opened = await render(feed, '', 'medium', { query, refreshAPI: 'legacy' })
    assert.equal(opened.previewFamily, family)
    if (param === 'deadline') assert.ok(opened.texts.includes('近期截止'))
    else {
      assert.equal(daySections(opened.tree).length, 5, '打开刷新保留五个日期入口')
      assert.ok(!opened.texts.includes('五日安排'), '日程标题不再占据顶部空间')
    }
  }
  for (const opts of [{ refreshAPI: 'legacy' }, { systemVersion: '16.7' }, { controlError: true }]) {
    const small = await render(feed, 'today', 'small', opts)
    assert.ok(!small.texts.includes('打开刷新'))
    assert.ok(!small.texts.includes('↻ 刷新'))
    assert.ok(small.tree.link.startsWith(feed.editorURL))
    assert.ok(!small.urls.some(url => url.startsWith('scriptable:')))
  }
  const unsupported = await render(feed, 'deadline', 'large', { controlError: true })
  assert.ok(unsupported.texts.includes('打开刷新'))
  assert.ok(!unsupported.texts.includes('等待数据'))
})

test('云文件空值、损坏和无效结构显示可恢复提示，不暴露 feed.schema 异常', async () => {
  const valid = snapshot(rawTasks, rawEvents, settings, now, 7)
  const invalidFeeds = [null, [], {}, { ...valid, at: 'invalid' },
    { ...valid, zone: 'invalid-zone' }, { ...valid, days: [null] },
    { ...valid, events: [null] }, { ...valid, deadlines: [null] }]
  for (const cloudText of [null, '', '  ', '{partial', 'null', ...invalidFeeds.map(value => JSON.stringify(value))]) {
    const view = await render(null, 'today', 'large', { cloudText })
    assert.ok(view.texts.includes('等待数据'))
    assert.ok(view.texts.some(text => text.includes('打开 Scriptable')))
    assert.ok(!view.texts.some(text => /feed\.schema|null is not|Unexpected|invalid-zone/.test(text)))
    assert.equal(view.cacheWrites.length, 0)
    assert.equal(view.tree.refreshAfterDate.valueOf(), now.valueOf() + 5 * 60000)
  }
})

test('iCloud 间歇不可读时用手机上一次完整摘要，三种尺寸和截止继续展示', async () => {
  const feed = snapshot(rawTasks, rawEvents, settings, now, 7)
  const primed = await render(feed)
  assert.equal(primed.cacheWrites.length, 1)
  const original = [...primed.localFiles.values()][0]
  for (const options of [{ cloudText: null }, { cloudText: 'null' }, { cloudText: '{partial' },
    { cloudText: '' }, { readError: true }, { downloaded: false }, { offline: true, cloudText: null }]) {
    for (const family of ['small', 'medium', 'large']) for (const param of ['today', 'deadline']) {
      const view = await render(feed, param, family, { ...options, localFiles: primed.localFiles })
      assert.ok(!view.texts.includes('等待数据'))
      assert.ok(view.texts.includes(param === 'today' ? '整理讲义' : '课程设计'))
      assert.ok(view.texts.some(text => text.startsWith('缓存 · ') && text.includes('23:00')))
      assert.equal(view.cacheWrites.length, 0)
      assert.equal([...primed.localFiles.values()][0], original)
      assert.equal(view.tree.refreshAfterDate.valueOf(), now.valueOf() + 5 * 60000)
    }
  }
})

test('有效云摘要优先并整份替换旧缓存，缩小范围和撤回编辑地址后不会复活', async () => {
  const week = { ...snapshot(rawTasks, rawEvents, settings, now, 7), editorURL: 'https://planner.example' }
  const first = await render(week)
  const reduced = snapshot([], [], settings, now)
  const fresh = await render(reduced, 'today', 'medium', { localFiles: first.localFiles })
  assert.ok(!fresh.texts.includes('整理讲义'))
  assert.ok(!fresh.urls.some(url => url.startsWith('https://planner.example')))
  const cached = JSON.parse([...first.localFiles.values()][0])
  assert.equal(cached.days, undefined)
  assert.equal(cached.editorURL, undefined)
  const fallback = await render(null, 'today', 'medium', { cloudText: null, localFiles: first.localFiles })
  assert.ok(!fallback.texts.includes('整理讲义'))
  assert.equal(fallback.texts.filter(text => text === '尚未同步').length, 4)
  assert.ok(fallback.texts.some(text => text.startsWith('缓存 · ')))
  const unchanged = await render(reduced, 'today', 'medium', { localFiles: first.localFiles })
  assert.equal(unchanged.cacheWrites.length, 0)
})

test('缓存读写异常不隐藏有效云数据；缓存损坏或源文件移除不冒充空日程', async () => {
  const feed = snapshot(rawTasks, rawEvents, settings, now, 7)
  const broken = new Map([['/local/dayfold-widget-v1-last-good.json', '{partial']])
  const failedWrite = await render(feed, 'today', 'large', { localFiles: broken, cacheWriteError: true })
  assert.ok(failedWrite.texts.includes('整理讲义'))
  assert.ok(!failedWrite.texts.includes('等待数据'))
  assert.equal(failedWrite.tree.refreshAfterDate.valueOf(), now.valueOf() + 5 * 60000)
  const failedBoth = await render(feed, 'today', 'large', { cloudText: null, localFiles: broken })
  assert.ok(failedBoth.texts.includes('等待数据'))
  assert.ok(!failedBoth.texts.includes('暂无安排'))
  const good = await render(feed)
  const removed = await render(null, 'today', 'large', { exists: false, localFiles: good.localFiles })
  assert.ok(removed.texts.includes('等待 Mac 开启小组件同步'))
  assert.ok(!removed.texts.includes('整理讲义'))
  assert.equal(good.localFiles.size, 0)
})

test('缩小范围后缓存写入失败也清除旧副本，下次读取失败不能恢复已撤回范围', async () => {
  const week = { ...snapshot(rawTasks, rawEvents, settings, now, 7), editorURL: 'https://planner.example' }
  const first = await render(week)
  const reduced = snapshot([], [], settings, now)
  const fresh = await render(reduced, 'today', 'medium', { localFiles: first.localFiles, cacheWriteError: true })
  assert.ok(!fresh.texts.includes('等待数据'))
  assert.equal(first.localFiles.size, 0)
  const fallback = await render(null, 'today', 'medium', { cloudText: null, localFiles: first.localFiles })
  assert.ok(fallback.texts.includes('等待数据'))
  assert.ok(!fallback.texts.includes('整理讲义'))
  assert.ok(!fallback.urls.some(url => url.startsWith('https://planner.example')))
})

test('Scriptable 小中大尺寸、旧摘要、固定/相对日期、跳转明细与截止读条', async () => {
  const ongoing = { ...rawTasks[0], id: 'lecture', status: 'in_progress' }
  const dated = {
    id: 'next',
    title: '课件归档',
    status: 'completed',
    dueAt: '2030-01-10T03:30:00Z',
  }
  const later = {
    ...rawEvents[0],
    title: '周五讲座',
    startAt: '2030-01-11T04:30:00Z',
    endAt: '2030-01-11T07:00:00Z',
  }
  const basics = snapshot(
    [ongoing, dated],
    [...rawEvents, later],
    settings,
    now,
  )
  const week = snapshot(
    [ongoing, dated],
    [...rawEvents, later],
    settings,
    now,
    7,
  )
  for (const [feed, mode, family, wanted] of [
    [
      basics,
      'today',
      'medium',
      ['课程设计', '进行中', '+1 项', '尚未同步'],
    ],
    [basics, 'today', 'small', ['1/9', '周三', '23:30–24:00', '整理讲义']],
    [basics, 'tomorrow', 'medium', ['在 Mac 启用七日同步']],
    [
      week,
      '+1',
      'medium',
      ['明天', '00:00–01:30', '+1 项'],
    ],
    [week, '2030-01-11', 'small', ['1/11', '周五', '00:00', '截止', '课程设计']],
    [
      week,
      'today',
      'large',
      [
        '9',
        '10',
        '11',
        '12',
        '13',
        '周五讲座',
        '课件归档',
      ],
    ],
    [week, '2030-01-24', 'small', ['此日期超出当前七日摘要']],
    [week, '2030-02-30', 'small', ['参数可填']],
    [null, 'today', 'medium', ['等待数据']],
  ]) {
    const view = await render(feed, mode, family)
    const { texts } = view
    if (family === 'medium' && ['today', '+1'].includes(mode) && feed) {
      assertDayRange(view, mode === '+1' ? '1.10—1.14' : '1.9—1.13')
      assert.ok(!texts.includes('五日安排'))
    }
    for (const value of wanted)
      assert.ok(
        texts.some((text) => text.includes(value)),
        mode + '/' + family + ' missing ' + value + ' in ' + texts.join(' / '),
      )
  }
  for (const family of ['small', 'medium', 'large']) {
    const { texts, rects } = await render(week, 'deadline', family)
    for (const wanted of ['截止', '课程设计', '剩余', '时间剩余', '完成 40%'])
      assert.ok(texts.some((t) => t.includes(wanted)))
    assert.equal(rects.length, 2)
    assert.ok(rects[1] > 0 && rects[1] < rects[0])
  }
  const { urls } = await render(week, 'today', 'medium')
  assert.equal(urls.length, 5)
  const link = urls.find((u) => u.includes('date=2030-01-10'))
  const query = Object.fromEntries(new URL(link).searchParams)
  const detail = await render(week, 'today', 'medium', { query })
  assert.ok(detail.tableShown)
  assert.ok(
    detail.details.some(
      ([name, detail]) =>
        name === '课件归档' && detail.includes('11:30 · 截止 · 已完成'),
    ),
  )
  assert.ok(detail.details.every(([name]) => name !== '周五讲座'))
  assert.ok(
    (
      await render(basics, 'today', 'medium', {
        at: new Date('2030-01-10T15:00:00Z'),
      })
    ).texts.some((t) => t.includes('等待今天的摘要')),
  )
  const offline = await render(basics, 'deadline', 'small', {
    at: new Date('2030-01-12T01:00:00Z'),
    offline: true,
  })
  assert.ok(
    offline.texts.some((t) => t.includes('离线')) &&
      offline.texts.some((t) => t.includes('逾期')),
  )
})

test('五日总览保留空日，待确认按时间进入预览，未显示的日程保留余量', async () => {
  const day = '2030-01-11'
  const pending = { id: 'pending', title: '示例同学17:00后可约', status: 'todo',
    startAt: day+'T09:00:00Z', tags: ['待确认约课'] }
  const events = [
    { id: 'afternoon', title: '上课', startAt: day+'T07:00:00Z', endAt: day+'T09:00:00Z' },
    { id: 'evening', title: 'PTE课程', startAt: day+'T13:00:00Z', endAt: day+'T14:00:00Z' },
  ]
  const visibleRange = { ...pending, id:'range', title:'示例同学模拟可约｜12:00–14:00',
    startAt:'2030-01-13T04:00:00Z' }
  const feed = snapshot([pending, visibleRange], events, settings, now, 7)
  const view = await render(feed, 'today', 'large')
  for (const value of ['今天', '明天', '11', '12', '13', '暂无安排', '15:00–17:00', '12:00–14:00', '示例同学模拟', '待确认'])
    assert.ok(view.texts.some(text => text.includes(value)), '五日视图缺少 '+value)
  const third = daySections(view.tree)[2]
  assert.deepEqual(shownTitles(third, feed.days[2]), ['上课', '示例同学17:00后可约'])
  assert.ok(sectionTexts(third).some(text => /(?:另有\s*|\+)1(?:\s|项|待确认|$)/.test(text)))
  assert.equal(view.urls.filter(url => url.includes('date=')).length, 5)
  const legacy = await render(snapshot([], [], settings, now), 'today', 'medium')
  assert.equal(legacy.texts.filter(value => value === '尚未同步').length, 4)
})
function descendants(node) {
  return [node, ...(node.children || []).flatMap(descendants)]
}
function daySections(tree) {
  return descendants(tree).filter(node => node !== tree && node.link && new URL(node.link).searchParams.has('date'))
}
function assertDayRange(view, wanted) {
  const canonical = value => value.replace(/\s/g, '').replace(/[–-]/g, '—').replace(/(^|[.—])0(?=\d)/g, '$1')
  assert.ok(view.texts.some(value => canonical(value) === wanted), '数字日期范围应为 ' + wanted)
}
function assertParallelDays(tree, sections) {
  assert.ok(descendants(tree).some(node => {
    if (node.layout !== 'horizontal') return false
    const nested = descendants(node)
    return nested.includes(sections[0]) && nested.includes(sections[1]) && !nested.includes(sections[2])
  }), '头两日应在同一原生横向容器中并列，不能退回顺排列表')
}
function sectionTexts(section) {
  return descendants(section).filter(node => node.kind === 'text').map(node => node.text)
}
function shownTitles(section, group) {
  const titles = [...group.events, ...group.tasks].map(item => item.title)
  return sectionTexts(section).flatMap(value => {
    const title = titles.find(title => value === title || value.endsWith(' · ' + title))
    return title ? [title] : []
  })
}
function titleNode(section, title) {
  return descendants(section).find(node => node.kind === 'text' &&
    (node.text === title || node.text.endsWith(' · ' + title)))
}
function layoutFeed() {
  const makeEvent = (day, title, start, end, status = 'todo') => ({
    title, startAt: new Date(day + 'T' + start + ':00+08:00').toISOString(),
    endAt: new Date(day + 'T' + end + ':00+08:00').toISOString(), status,
  })
  const days = Array.from({ length: 7 }, (_, offset) => ({
    day: '2030-01-' + String(9 + offset).padStart(2, '0'),
    events: [], tasks: [], eventCount: 0, taskCount: 0,
  }))
  days[0].events = [
    makeEvent(days[0].day, '早课已结束', '08:00', '09:00'),
    makeEvent(days[0].day, '当前课程', '10:00', '11:00'),
    makeEvent(days[0].day, '下午课程一', '13:00', '14:00'),
    makeEvent(days[0].day, '下午课程二', '15:00', '16:00'),
    makeEvent(days[0].day, '取消课程', '17:00', '18:00', 'cancelled'),
    makeEvent(days[0].day, '晚课', '21:00', '22:00'),
  ]
  days[0].tasks = [
    { title: '持续跟进任务', status: 'todo', role: 'started', at: null },
    { title: '待确认约课', status: 'todo', tentative: true, role: 'start', at: days[0].day + 'T12:00:00+08:00' },
  ]
  days[1].events = Array.from({ length: 5 }, (_, index) =>
    makeEvent(days[1].day, '明天课程' + (index + 1), String(8 + index).padStart(2, '0') + ':00', String(9 + index).padStart(2, '0') + ':00'))
  for (const day of days.slice(2)) day.events = Array.from({ length: 3 }, (_, index) =>
    makeEvent(day.day, day.day + '课程' + (index + 1), String(8 + index).padStart(2, '0') + ':00', String(9 + index).padStart(2, '0') + ':00'))
  for (const day of days) { day.eventCount = day.events.length; day.taskCount = day.tasks.length }
  days[1].eventCount = 7 // The total can exceed the subset delivered in the snapshot.
  const feed = { ...snapshot([], [], settings, now, 7), days, editorURL: 'https://planner.example' }
  // Most layout fixtures intentionally exercise the legacy optional-count feed.
  // Their tests replace deadlines directly; do not carry an unrelated zero total.
  delete feed.deadlineCount
  return feed
}
test('大号并列两日合计最多七项，后三日保留两项且余量按完整总数', async () => {
  const feed = layoutFeed()
  const view = await render(feed, 'today', 'large', { at: new Date('2030-01-09T02:30:00Z') })
  const sections = daySections(view.tree)
  assert.equal(sections.length, 5)
  assertParallelDays(view.tree, sections)
  assert.deepEqual(sections.map((section, i) => shownTitles(section, feed.days[i]).length), [4, 3, 2, 2, 2])
  assert.deepEqual(shownTitles(sections[0], feed.days[0]), ['当前课程', '待确认约课', '下午课程一', '下午课程二'])
  assert.ok(sectionTexts(sections[0]).includes('进行中'))
  assert.ok(sectionTexts(sections[0]).includes('待确认'))
  assert.ok(sectionTexts(sections[0]).indexOf('10:00–11:00') < sectionTexts(sections[0]).indexOf('当前课程'), '并列列内时间在上、标题在下')
  assert.equal(titleNode(sections[0], '待确认约课').textColor.hex, titleNode(sections[0], '下午课程一').textColor.hex,
    '必要状态在独立标签表达，待确认标题仍保持可读的主文字色')
  assert.ok(!view.texts.some(text => text === '已确认'), '常规确定日程不重复占一列状态')
  for (const value of ['10:00–11:00', '13:00–14:00', '15:00–16:00']) assert.ok(view.texts.includes(value))
  for (const [index, hidden] of [[0, 4], [1, 4]])
    assert.ok(sectionTexts(sections[index]).some(text => new RegExp('(?:另有\\s*|\\+)' + hidden + '(?:\\s|项|待确认|$)').test(text)), '余量包含摘要中未完整下发的事项')
  assert.deepEqual(sections.map(section => new URL(section.link).searchParams.get('date')), feed.days.slice(0, 5).map(day => day.day))
  const medium = await render(feed, 'today', 'medium', { at: new Date('2030-01-09T02:30:00Z') })
  const mediumSections = daySections(medium.tree)
  assert.equal(mediumSections.length, 5)
  assert.ok(mediumSections.every((section, i) => shownTitles(section, feed.days[i]).length === 1))
})

test('并列列内最多四项，共享七项并给另一非空日保留位置', async () => {
  for (const [todayCount, tomorrowCount, expected] of [[8, 1, [4, 1]], [1, 8, [1, 4]], [2, 5, [2, 4]], [8, 0, [4, 0]], [0, 8, [0, 4]], [4, 4, [4, 3]], [8, 8, [4, 3]]]) {
    const feed = layoutFeed()
    for (const [index, count] of [todayCount, tomorrowCount].entries()) {
      const day = feed.days[index]
      const template = day.events[0]
      day.events = Array.from({ length: count }, (_, n) => ({ ...template, title: '预算日' + index + '事项' + n,
        startAt: day.day + 'T' + String(12 + n).padStart(2, '0') + ':00:00+08:00',
        endAt: day.day + 'T' + String(13 + n).padStart(2, '0') + ':00:00+08:00', status: 'todo' }))
      day.tasks = []; day.eventCount = count; day.taskCount = 0
    }
    const view = await render(feed, 'today', 'large', { at: new Date('2030-01-09T02:30:00Z') })
    const sections = daySections(view.tree)
    assert.deepEqual(sections.slice(0, 2).map((section, i) => shownTitles(section, feed.days[i]).length), expected,
      todayCount + '/' + tomorrowCount + '应保留双栏各自的四项上限与七项总预算')
  }
})

test('并列头两日跟随所选起点，tomorrow与固定日期仍完整覆盖连续五天', async () => {
  const feed = layoutFeed()
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  for (const [parameter, start, expectedRange] of [
    ['today', 9, '1.9—1.13'],
    ['tomorrow', 10, '1.10—1.14'],
    ['+2', 11, '1.11—1.15'],
    ['2030-01-12', 12, '1.12—1.16'],
  ]) {
    const view = await render(feed, parameter, 'large', options)
    const sections = daySections(view.tree)
    const dates = Array.from({ length: 5 }, (_, offset) => '2030-01-' + String(start + offset).padStart(2, '0'))
    assert.equal(sections.length, 5, parameter + '必须保留全部五个日期区域')
    assert.deepEqual(sections.map(section => new URL(section.link).searchParams.get('date')), dates)
    assertParallelDays(view.tree, sections)
    assert.ok(!view.texts.includes('五日安排'), '标题移除后日期、明细和范围仍完整')
    assertDayRange(view, expectedRange)
    for (const [index, section] of sections.slice(0, 2).entries()) {
      const group = feed.days.find(day => day.day === dates[index])
      assert.ok(shownTitles(section, group).length >= 1, parameter + '的头两日应展示实际事项')
      assert.ok(shownTitles(section, group).length <= 4)
    }
    if (start === 12) {
      assert.ok(sectionTexts(sections[4]).includes('尚未同步'), '末日超出摘要时保留日期和未知状态')
      assert.ok(!sectionTexts(sections[4]).includes('暂无安排'))
    }
  }
})

test('紧凑屏幕的大号保留并列五日但每列最多三项，旋转不改变配置或顺序', async () => {
  const feed = layoutFeed()
  const at = new Date('2030-01-09T02:30:00Z')
  for (const [width, height, expectedCanvas, expectedCounts] of [
    [375, 667, { width: 321, height: 324 }, [3, 3]],
    [320, 568, { width: 292, height: 311 }, [3, 3]],
    [360, 780, { width: 329, height: 345 }, [4, 3]],
  ]) {
    const normal = await render(feed, 'today', 'large', { at, screenSize: { width, height } })
    const rotated = await render(feed, 'today', 'large', { at, screenSize: { width: height, height: width } })
    assert.deepEqual(normal.canvas, expectedCanvas)
    assert.deepEqual(rotated.canvas, expectedCanvas)
    assert.deepEqual(rotated.texts, normal.texts, '旋转后应选择同一小组件尺寸及事项')
    const sections = daySections(normal.tree)
    assert.equal(sections.length, 5)
    assertParallelDays(normal.tree, sections)
    assert.deepEqual(sections.slice(0, 2).map((section, i) => shownTitles(section, feed.days[i]).length), expectedCounts)
    assert.equal(shownTitles(sections[0], feed.days[0])[0], '当前课程')
    assert.ok(normal.texts.includes('10:00–11:00'), '紧凑尺寸仍保留完整起止时间')
    assert.ok(!normal.texts.includes('等待数据'))
    assert.equal(descendants(normal.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
  }
})

test('紧凑小号显示一项并标余量，中号仍保留五个日期及必要状态', async () => {
  const feed = layoutFeed()
  const deadlineFeed = { ...feed, deadlines: snapshot(rawTasks, rawEvents, settings, now).deadlines }
  const at = new Date('2030-01-09T02:30:00Z')
  for (const [width, height, smallEdge, mediumWidth] of [[320, 568, 141, 292], [375, 667, 148, 321]]) {
    const options = { at, screenSize: { width, height } }
    const small = await render(feed, 'today', 'small', options)
    assert.deepEqual(small.canvas, { width: smallEdge, height: smallEdge })
    assert.deepEqual(shownTitles(small.tree, feed.days[0]), ['当前课程'])
    assert.ok(small.texts.some(value => value.includes('10:00–11:00')))
    assert.ok(small.texts.some(value => value.includes('进行中')))
    assert.ok(small.texts.some(value => /\+7(?:\s|项|$)/.test(value)), '缩减可见项后须准确标出全部余量')
    const medium = await render(feed, 'today', 'medium', options)
    assert.deepEqual(medium.canvas, { width: mediumWidth, height: smallEdge })
    const sections = daySections(medium.tree)
    assert.equal(sections.length, 5)
    assert.ok(sections.every((section, i) => shownTitles(section, feed.days[i]).length === 1))
    assert.ok(medium.texts.includes('进行中'))
    for (const family of ['small', 'medium']) {
      const deadline = await render(deadlineFeed, 'deadline', family, options)
      assert.ok(!deadline.texts.includes('等待数据'))
      assert.ok(deadline.texts.includes('课程设计'))
      assert.ok(deadline.texts.some(value => value.startsWith('时间剩余 ')))
      assert.ok(deadline.texts.includes('完成 40%'))
    }
  }
})

test('缺少屏幕接口、接口失败及未知屏幕均使用基准尺寸且不产生数据错误', async () => {
  const feed = layoutFeed()
  const at = new Date('2030-01-09T02:30:00Z')
  for (const screenOptions of [{}, { screenSize: null }, { screenSize: () => { throw Error('unavailable screen API') } },
    { screenSize: { width: 333, height: 700 } }, { screenSize: { width: 700, height: 333 } },
    { screenSize: { width: NaN, height: Infinity } }]) {
    for (const [family, expectedCanvas, wanted] of [
      ['small', { width: 155, height: 155 }, 2],
      ['medium', { width: 329, height: 155 }, 1],
      ['large', { width: 329, height: 345 }, 4],
    ]) {
      const view = await render(feed, 'today', family, { at, ...screenOptions })
      assert.deepEqual(view.canvas, expectedCanvas)
      assert.ok(!view.texts.includes('等待数据'))
      const today = family === 'small' ? view.tree : daySections(view.tree)[0]
      assert.equal(shownTitles(today, feed.days[0]).length, wanted)
    }
  }
})

test('小号保留两项和完整时段，长标题单行截断而非继续缩小字号', async () => {
  const feed = layoutFeed()
  const title = '当前课程带有很长的中文标题与 English reading discussion'
  feed.days[0].events[1].title = title
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  const small = await render(feed, 'today', 'small', options)
  assert.deepEqual(shownTitles(small.tree, feed.days[0]), [title, '待确认约课'])
  assert.ok(small.texts.some(value => value.includes('10:00–11:00')))
  assert.ok(small.texts.some(value => value.includes('待确认')))
  for (const family of ['small', 'medium', 'large']) {
    const view = await render(feed, 'today', family, options)
    const node = titleNode(view.tree, title)
    assert.ok(node, family + '保留高优先级事项')
    assert.equal(node.lineLimit, 1)
    assert.equal(node.minimumScaleFactor, 1)
    assert.ok(node.font.size >= 11.5, family + '通过截断而非极小字号容纳长标题')
  }
})

test('空日与未同步分开，实际今天明天和日期链接随工作台午夜顺延', async () => {
  const feed = layoutFeed()
  feed.days[3].events = []; feed.days[3].eventCount = 0
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  const view = await render(feed, 'today', 'large', options)
  const sections = daySections(view.tree)
  assert.equal(shownTitles(sections[3], feed.days[3]).length, 0)
  assert.ok(sectionTexts(sections[3]).includes('暂无安排'))
  const relative = await render(feed, 'tomorrow', 'large', options)
  assert.equal(new URL(daySections(relative.tree)[0].link).searchParams.get('date'), '2030-01-10')
  assert.ok(sectionTexts(daySections(relative.tree)[0]).includes('明天'))
  const midnight = await render(feed, 'today', 'large', { at: new Date('2030-01-09T16:01:00Z') })
  const shifted = daySections(midnight.tree)
  assert.equal(new URL(shifted[0].link).searchParams.get('date'), '2030-01-10')
  assert.ok(sectionTexts(shifted[0]).includes('今天'))
  assert.ok(sectionTexts(shifted[1]).includes('明天'))
  const legacy = await render(snapshot([], [], settings, now), 'today', 'large')
  assert.equal(legacy.texts.filter(value => value === '尚未同步').length, 4)
  assert.ok(!legacy.texts.includes('等待数据'))
})

test('已结束完成取消仍可在末尾查看，必要状态与任务截止语义保留', async () => {
  const feed = layoutFeed()
  feed.days[0].events = [feed.days[0].events[0], { ...feed.days[0].events[1], title: '已完成课程', status: 'completed' }, feed.days[0].events[4]]
  feed.days[0].tasks = [{ title: '今日截止任务', status: 'todo', role: 'due', at: '2030-01-09T18:00:00+08:00' }]
  feed.days[0].eventCount = 3; feed.days[0].taskCount = 1
  feed.days[1].events = []; feed.days[1].eventCount = 0
  const view = await render(feed, 'today', 'large', { at: new Date('2030-01-09T02:30:00Z') })
  const today = daySections(view.tree)[0]
  assert.deepEqual(shownTitles(today, feed.days[0]), ['今日截止任务', '早课已结束', '已完成课程', '取消课程'])
  for (const state of ['截止', '已结束', '已完成', '已取消']) assert.ok(sectionTexts(today).some(value => value.includes(state)))
})

test('进行中的独立任务也优先，摘要有数量但没有明细时不冒充空日', async () => {
  const feed = layoutFeed()
  const day = feed.days[0]
  day.events = [day.events[2]]
  day.tasks = [{ title: '正在整理的独立任务', status: 'in_progress', role: 'ongoing', at: null }]
  day.eventCount = 1; day.taskCount = 1
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  for (const family of ['small', 'medium', 'large']) {
    const view = await render(feed, 'today', family, options)
    assert.equal(shownTitles(family === 'small' ? view.tree : daySections(view.tree)[0], day)[0], '正在整理的独立任务')
    assert.ok(view.texts.some(value => value.includes('进行中')))
    const partial = { ...snapshot([], [], settings, now), taskCount: 2 }
    const noDetails = await render(partial, 'today', family)
    assert.ok(noDetails.texts.includes('暂无可显示明细'))
    assert.ok(!noDetails.texts.includes('暂无安排'))
    assert.ok(noDetails.texts.some(value => value.includes('+2')))
  }
})

function effectiveTextOpacity(node) {
  return (node.textOpacity ?? 1) * (node.textColor?.alpha ?? 1)
}
function timeNode(view, prefix) {
  return descendants(view.tree).find(node => node.kind === 'text' && node.text.startsWith(prefix))
}
function tentativeFeed(kind = 'task') {
  const feed = { ...snapshot([], [], settings, now, 7), editorURL: 'https://planner.example' }
  const day = feed.days[0]
  if (kind === 'event') {
    day.events = [
      { title: '关联模拟', startAt: '2030-01-09T10:00:00+08:00', endAt: '2030-01-09T11:00:00+08:00', status: 'todo', tentative: true },
      { title: '确认会议', startAt: '2030-01-09T15:00:00+08:00', endAt: '2030-01-09T16:00:00+08:00', status: 'todo', tentative: false },
    ]
  } else {
    day.tasks = [
      { title: '独立沟通', status: 'todo', role: 'start', at: '2030-01-09T13:00:00+08:00', tentative: true },
      { title: '确认研讨', status: 'todo', role: 'start', at: '2030-01-09T14:00:00+08:00', tentative: false },
    ]
  }
  day.taskCount = day.tasks.length; day.eventCount = day.events.length
  feed.tasks = structuredClone(day.tasks); feed.events = structuredClone(day.events)
  feed.taskCount = day.taskCount; feed.eventCount = day.eventCount
  return feed
}

test('待确认仅由活跃任务标签派生到独立任务与关联时段，终态不产生标记或暴露私有字段', () => {
  const tasks = [
    { id: 'pending-task', title: '独立沟通', status: 'todo', startAt: '2030-01-09T13:00:00+08:00', tags: ['待确认约课'], description: 'private-details' },
    { id: 'pending-linked', title: '关联模拟任务', status: 'todo', startAt: '2030-01-09T14:00:00+08:00', tags: ['可约时间'] },
    { id: 'completed-linked', title: '完成任务', status: 'completed', startAt: '2030-01-09T15:00:00+08:00', tags: ['待确认约课'] },
    { id: 'cancelled-linked', title: '取消任务', status: 'cancelled', startAt: '2030-01-09T16:00:00+08:00', tags: ['待确认约课'] },
    { id: 'confirmed-linked', title: '确认任务', status: 'todo', startAt: '2030-01-09T17:00:00+08:00', tags: ['已确认课程'] },
  ]
  const events = tasks.slice(1).map((task, i) => ({ taskId: task.id, title: '关联时段' + i,
    startAt: task.startAt, endAt: new Date(Date.parse(task.startAt) + 3600000).toISOString() }))
  const before = structuredClone({ tasks, events })
  for (const rangeDays of [1, 7]) {
    const feed = snapshot(tasks, events, settings, new Date('2030-01-09T02:30:00Z'), rangeDays)
    const group = rangeDays === 7 ? feed.days[0] : feed
    assert.equal(group.tasks.find(item => item.title === '独立沟通').tentative, true)
    assert.equal(group.events.find(item => item.title === '关联时段0').tentative, true)
    for (const title of ['关联时段1', '关联时段2', '关联时段3'])
      assert.notEqual(group.events.find(item => item.title === title).tentative, true)
    const raw = JSON.stringify(feed)
    for (const secret of ['pending-linked', 'private-details', 'taskId', '待确认约课', '可约时间'])
      assert.ok(!raw.includes(secret), '摘要仅传显示所需布尔标记：' + secret)
  }
  assert.deepEqual({ tasks, events }, before, '弱化展示不完成或改写源记录')
})

test('待确认独立任务和关联时段在所有尺寸均弱化标题时间标签，保留可见顺序数量和点击', async () => {
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  for (const kind of ['task', 'event']) {
    const feed = tentativeFeed(kind), plain = structuredClone(feed)
    for (const group of [plain, ...plain.days]) {
      for (const item of [...group.tasks, ...group.events]) item.tentative = false
    }
    const title = kind === 'task' ? '独立沟通' : '关联模拟'
    const when = kind === 'task' ? '13:00' : '10:00–11:00'
    for (const appearance of ['light', 'dark']) for (const family of ['small', 'medium', 'large']) {
      const view = await render(feed, 'today', family, { ...options, appearance })
      const normal = await render(plain, 'today', family, { ...options, appearance })
      const fadedTitle = titleNode(view.tree, title), normalTitle = titleNode(normal.tree, title)
      const fadedTime = timeNode(view, when), normalTime = timeNode(normal, when)
      const labels = descendants(view.tree).filter(node => node.kind === 'text' &&
        (node.text === '待确认' || node.text.includes(' · 待确认')))
      assert.ok(fadedTitle && fadedTime && labels.length, kind + '/' + family + '保留明确标题、完整时间与待确认文字')
      for (const [node, reference] of [[fadedTitle, normalTitle], [fadedTime, normalTime]]) {
        const opacity = effectiveTextOpacity(node)
        assert.ok(opacity >= 0.5 && opacity <= 0.55, kind + '/' + family + '待确认正文约半透明，比旧版0.68有明显区别')
        assert.ok(opacity < effectiveTextOpacity(reference) * 0.6, '待确认正文显著弱于正常安排')
      }
      assert.equal(fadedTitle.font.weight, 'regular', '待确认标题使用常规字重')
      for (const label of labels) assert.ok(effectiveTextOpacity(label) >= 0.68 &&
        effectiveTextOpacity(label) > effectiveTextOpacity(fadedTitle) + 0.1, '状态标签保留更清楚的语义')
      assert.deepEqual(view.urls, normal.urls, '弱化不改变日期或网页编辑入口')
      assert.deepEqual(shownTitles(view.tree, feed.days[0]), shownTitles(normal.tree, plain.days[0]), '弱化不隐藏或重排可见事项')
      assert.deepEqual(view.texts.filter(value => value.startsWith('+')), normal.texts.filter(value => value.startsWith('+')), '余量计数不变')
      assert.equal(descendants(view.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
      assert.ok(!view.texts.includes('等待数据'))
    }
  }
})

test('完成取消记录即使旧摘要带有待确认标记也保留终态，不应用待确认弱化', async () => {
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  for (const kind of ['task', 'event']) for (const [status, caption] of [['completed', '已完成'], ['cancelled', '已取消']]) {
    const feed = tentativeFeed(kind), day = feed.days[0]
    const item = kind === 'task' ? day.tasks[0] : day.events[0]
    item.status = status
    day.tasks = kind === 'task' ? [item] : []
    day.events = kind === 'event' ? [item] : []
    day.taskCount = day.tasks.length; day.eventCount = day.events.length
    feed.tasks = structuredClone(day.tasks); feed.events = structuredClone(day.events)
    feed.taskCount = day.taskCount; feed.eventCount = day.eventCount
    for (const family of ['small', 'medium', 'large']) {
      const view = await render(feed, 'today', family, options)
      const node = titleNode(view.tree, item.title)
      assert.ok(node)
      assert.equal(effectiveTextOpacity(node), 1, '终态不能因旧tentative字段误套弱化')
      assert.ok(view.texts.some(value => value.includes(caption)))
      assert.ok(!view.texts.some(value => value.includes('待确认')), '终态文字不与待确认并存')
    }
  }
})

test('无网页入口时旧终态待确认摘要的Scriptable明细仍明确显示完成或取消', async () => {
  for (const kind of ['task', 'event']) for (const [status, caption] of [['completed', '已完成'], ['cancelled', '已取消']]) {
    const feed = tentativeFeed(kind)
    delete feed.editorURL
    const item = kind === 'task' ? feed.days[0].tasks[0] : feed.days[0].events[0]
    item.status = status
    assert.equal(item.tentative, true, 'fixture保留旧摘要中的矛盾标记')
    const view = await render(feed, 'today', 'large', {
      at: new Date('2030-01-09T02:30:00Z'), query: { view: 'day', date: feed.day },
    })
    assert.ok(view.tableShown)
    const detail = view.details.find(([title]) => title === item.title)
    assert.ok(detail, kind + '/' + status + '明细仍保留原记录')
    assert.ok(detail[1].includes(caption), '明细副标题保留真实终态')
    assert.ok(!detail[1].includes('待确认'), '终态不因旧标记混入待确认')
  }
})

test('精修一的暖中性色用于实际背景与正文，状态标签九磅且浅深色保持适配', async () => {
  const feed = layoutFeed(), options = { at: new Date('2030-01-09T02:30:00Z') }
  const light = await render(feed, 'today', 'large', options)
  const dark = await render(feed, 'today', 'large', { ...options, appearance: 'dark' })
  assert.equal(light.tree.backgroundColor.hex, '#F8F7F3')
  assert.equal(titleNode(light.tree, '当前课程').textColor.hex, '#28322D')
  assert.notEqual(titleNode(light.tree, '当前课程').font.weight, 'bold', '正文不用粗体争夺层级')
  for (const value of ['#687168', '#3B7356'])
    assert.ok(descendants(light.tree).some(node => node.textColor?.hex === value))
  for (const value of ['#E5EDE3', '#E5E6DE'])
    assert.ok(descendants(light.tree).some(node => node.backgroundColor?.hex === value))
  const currentLabel = descendants(light.tree).find(node => node.kind === 'text' && node.text === '进行中')
  assert.equal(currentLabel.font.size, 9)
  assert.notEqual(dark.tree.backgroundColor.hex, light.tree.backgroundColor.hex)
  assert.notEqual(titleNode(dark.tree, '当前课程').textColor.hex, titleNode(light.tree, '当前课程').textColor.hex)
})

test('截止大小号数量和月历入口保留，时间剩余与手工完成分别展示', async () => {
  const feed = layoutFeed()
  feed.deadlines = [
    { title: '逾期讲义', dueAt: '2030-01-08T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 40 },
    { title: '明日材料', dueAt: '2030-01-10T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 10 },
    { title: '下周练习', dueAt: '2030-01-13T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 80 },
  ]
  for (const [family, wanted] of [['small', 1], ['medium', 1], ['large', 3]]) {
    const view = await render(feed, 'deadline', family)
    assert.equal(feed.deadlines.filter(task => view.texts.includes(task.title)).length, wanted)
    assert.ok(view.texts.some(value => value.includes('逾期')))
    assert.ok(view.texts.includes('时间剩余 0%'))
    assert.ok(view.texts.includes('完成 40%'))
    assert.ok(!view.texts.some(value => /时间剩余.*完成/.test(value)), '两个比例各有明确独立文本')
    if (family === 'medium') {
      for (const dueAt of feed.deadlines.map(task => task.dueAt)) {
        const day = new Date(Date.parse(dueAt) + 8 * 3600000).toISOString().slice(0, 10)
        assert.ok(view.urls.some(url => new URL(url).searchParams.get('date') === day), '月历保留截止日期入口')
      }
    }
  }
})
test('已启用编辑时各尺寸和日期直接打开HTTPS网页，无链接时保留Scriptable明细', async () => {
  const origin = 'https://phone.ngrok-free.dev'
  const feed = { ...snapshot(rawTasks, rawEvents, settings, now, 7), editorURL: origin }
  for (const family of ['small', 'medium', 'large']) {
    for (const mode of ['today', 'deadline']) {
      const { urls } = await render(feed, mode, family)
      assert.ok(urls.length > 0)
      for (const value of urls) {
        const url = new URL(value)
        assert.equal(url.origin, origin)
        assert.equal(url.searchParams.get('view'), mode === 'today' ? 'today' : 'deadlines')
        assert.match(url.searchParams.get('date'), /^2030-01-\d{2}$/)
        assert.deepEqual([...url.searchParams.keys()].sort(), ['date', 'view'])
      }
    }
  }
  const dates = (await render(feed, 'today', 'medium')).urls.map(value => new URL(value).searchParams.get('date'))
  for (const day of ['09', '10', '11', '12', '13']) assert.ok(dates.includes('2030-01-' + day))
  const empty = { ...snapshot([], [], settings, now), editorURL: origin }
  assert.ok((await render(empty, 'deadline', 'small')).urls.some(value => value.includes('view=deadlines')))
  for (const editorURL of [undefined, 'http://phone.example', 'javascript:alert(1)', 'https://user:secret@phone.example', origin + '?token=secret']) {
    const { urls } = await render({ ...feed, editorURL }, 'today', 'medium')
    assert.ok(urls.every(value => value.startsWith('scriptable:///run/')))
  }
})

function sizeCapacityFeed(counts) {
  const feed = layoutFeed()
  for (const [index, count] of counts.entries()) {
    const group = feed.days[index]
    group.events = Array.from({ length: count }, (_, item) => ({
      title: '尺寸日' + index + '安排' + (item + 1), status: 'todo',
      startAt: group.day + 'T' + String(9 + item).padStart(2, '0') + ':00:00+08:00',
      endAt: group.day + 'T' + String(10 + item).padStart(2, '0') + ':00:00+08:00',
    }))
    group.tasks = []; group.taskCount = 0; group.eventCount = count
  }
  return feed
}
function visibleDailyCounts(view, feed) {
  const sections = daySections(view.tree)
  assert.equal(sections.length, 5, '每种多日布局保留五个独立日期入口')
  return sections.map((section, index) => shownTitles(section, feed.days[index]).length)
}

test('日程组件移除冗余标题，日期范围位于现有页脚且不影响截止视图', async () => {
  const feed = sizeCapacityFeed([2, 3, 2, 1, 0])
  const options = { at: new Date('2030-01-09T02:30:00Z'), systemVersion: '27.0' }
  for (const family of ['small', 'medium', 'large', 'extraLarge', 'extraLargePortrait']) {
    const view = await render(feed, 'today', family, options)
    assert.ok(!view.texts.includes('五日安排'), family + '不再为标题增加一整行')
    const range = view.texts.find(value => value.includes('—') && /\d{2}\.\d{2}/.test(value))
    if (family === 'small') assert.equal(range, undefined, '小号保留自己的单日日期')
    else {
      assertDayRange(view, '1.9—1.13')
      const footer = view.tree.children.at(-1)
      assert.ok(sectionTexts(footer).includes(range), '日期范围应和更新时间及刷新共用现有页脚')
      assert.ok(sectionTexts(footer).some(value => value.startsWith('更新 ') || value.startsWith('待同步 · ')))
      assert.equal(descendants(footer).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
    }
    const deadline = await render(deadlineCapacityFeed(), 'deadline', family, options)
    assert.equal(deadline.texts.some(value => /\d{2}\.\d{2}—\d{2}\.\d{2}/.test(value)), false, '截止页脚不混入五日日期范围')
  }
})

test('大号不等条数与空列使用自然高度顶部锚定，两日日期字级一致', async () => {
  const options = { at: new Date('2030-01-09T02:30:00Z') }
  for (const screenSize of [undefined, { width: 320, height: 568 }]) {
    for (const counts of [[2, 3], [3, 2], [0, 3], [3, 0]]) {
      const feed = sizeCapacityFeed([...counts, 2, 1, 0])
      const view = await render(feed, 'today', 'large', { ...options, ...(screenSize ? { screenSize } : {}) })
      const sections = daySections(view.tree).slice(0, 2)
      assert.equal(sections.length, 2)
      const numerals = sections.map((section, index) => titleNode(section, String(9 + index)))
      for (const section of sections) {
        assert.equal(section.layout, 'vertical')
        assert.equal(section.alignment, 'start', '每一列都明确顶部对齐')
        assert.equal(section.size.height, 0, '内容列使用自然高度，避免固定高列内的主轴偏移')
        assert.equal(section.children[0].layout, 'horizontal', '日期头部前不根据事项数插入留白')
      }
      assert.equal(numerals[0].font.size, numerals[1].font.size, '两日日号使用相同字级和行框')
      assert.equal(numerals[0].font.size, screenSize ? 23 : 25)
      assert.deepEqual(visibleDailyCounts(view, feed).slice(0, 2), counts)
      assertParallelDays(view.tree, daySections(view.tree))
    }
  }
})

test('旧系统缓存旧日摘要时日期范围仍与更新时间和打开刷新共用页脚', async () => {
  const feed = sizeCapacityFeed([2, 3, 2, 1, 0])
  feed.at = '2030-01-08T00:00:00Z'
  const at = new Date('2030-01-09T02:30:00Z')
  for (const family of ['medium', 'large']) {
    const primed = await render(feed, 'today', family, { at })
    const view = await render(null, 'today', family, {
      at, systemVersion: '16.7', cloudText: null, localFiles: primed.localFiles,
      screenSize: { width: 320, height: 568 },
    })
    const footer = view.tree.children.at(-1), values = sectionTexts(footer)
    assert.ok(values.some(value => value.startsWith('缓存 · ') && value.includes('01-08')))
    assertDayRange(view, '1.9—1.13')
    assert.ok(values.includes('打开刷新'))
    assert.ok(view.urls.some(url => url.startsWith('scriptable:') && new URL(url).searchParams.get('family') === family))
    assert.ok(!view.texts.includes('等待数据'))
  }
})

test('竖向超大使用独立五日分区和较大字级，今明及后三日分别展开更多明细', async () => {
  const feed = sizeCapacityFeed([8, 8, 6, 6, 6]), before = structuredClone(feed)
  const view = await render(feed, 'today', 'extraLargePortrait', {
    at: new Date('2030-01-09T02:30:00Z'), systemVersion: '27.0', screenSize: { width: 393, height: 852 },
  })
  const sections = daySections(view.tree), counts = visibleDailyCounts(view, feed)
  assert.ok(counts.slice(0, 2).every(count => count >= 3 && count <= 5))
  assert.ok(counts[0] + counts[1] > 7 && counts[0] + counts[1] <= 8,
    '今明不能沿用中号一条或普通大号七项预算')
  assert.deepEqual(counts.slice(2), [3, 3, 3])
  assert.ok(!descendants(view.tree).some(node => node.layout === 'horizontal' &&
    sections.filter(section => descendants(node).includes(section)).length > 1),
  '竖向超大以全宽日期分区顺排，避免窄屏双栏消耗完整标题宽度')
  assert.ok(titleNode(sections[0], shownTitles(sections[0], feed.days[0])[0]).font.size >= 15)
  assert.ok(timeNode(view, '10:00–11:00').font.size >= 10.5)
  for (const [index, section] of sections.entries()) {
    assert.equal(new URL(section.link).searchParams.get('date'), feed.days[index].day)
    assert.ok(sectionTexts(section).some(value => value.includes('+' + (feed.days[index].eventCount - counts[index]))),
      '容量之外的日程仍明确显示余量')
  }
  assert.ok(!view.texts.includes('等待数据'))
  assert.deepEqual(feed, before, '组件尺寸变化不修改业务数据或摘要内容')
})

test('竖向超大为另一非空日留位置并利用空闲容量，普通大号保持原有上限', async () => {
  const options = { at: new Date('2030-01-09T02:30:00Z'), systemVersion: '27.0' }
  for (const [counts, wanted] of [
    [[8, 1, 1, 1, 0], [5, 1]], [[1, 8, 1, 1, 0], [1, 5]],
    [[8, 0, 1, 1, 0], [5, 0]], [[0, 8, 1, 1, 0], [0, 5]],
  ]) {
    const feed = sizeCapacityFeed(counts)
    const portrait = await render(feed, 'today', 'extraLargePortrait', options)
    assert.deepEqual(visibleDailyCounts(portrait, feed).slice(0, 2), wanted)
    const regular = await render(feed, 'today', 'large', options)
    const regularCounts = visibleDailyCounts(regular, feed).slice(0, 2)
    assert.ok(regularCounts.every(count => count <= 4))
    assert.ok(regularCounts.reduce((sum, count) => sum + count, 0) <= 7)
  }
})

test('横向超大以五个日期并列使用宽度，容量与竖向超大分别计算', async () => {
  const feed = sizeCapacityFeed([8, 8, 6, 6, 6])
  const view = await render(feed, 'today', 'extraLarge', {
    at: new Date('2030-01-09T02:30:00Z'), systemVersion: '27.0', screenSize: { width: 1024, height: 1366 },
  })
  const sections = daySections(view.tree), counts = visibleDailyCounts(view, feed)
  assert.ok(counts.slice(0, 2).every(count => count >= 5 && count <= 6))
  assert.deepEqual(counts.slice(2), [4, 4, 4])
  assert.ok(descendants(view.tree).some(node => node.layout === 'horizontal' &&
    sections.every(section => descendants(node).includes(section))), '五个日期应在同一横向原生容器中并列')
  for (const [index, section] of sections.entries()) {
    assert.equal(new URL(section.link).searchParams.get('date'), feed.days[index].day)
    assert.ok(sectionTexts(section).some(value => value.includes('+' + (feed.days[index].eventCount - counts[index]))))
  }
  assert.ok(!view.texts.includes('等待数据'))
})

test('新增超大尺寸保留日期起点、空日和范围外状态，不凭更多空间扩大同步授权', async () => {
  const feed = sizeCapacityFeed([2, 2, 2, 0, 2, 2, 2]), at = new Date('2030-01-09T02:30:00Z')
  for (const family of ['extraLarge', 'extraLargePortrait']) {
    for (const [param, start] of [['today', 9], ['tomorrow', 10], ['+2', 11], ['2030-01-12', 12]]) {
      const view = await render(feed, param, family, { at, systemVersion: '27.0' })
      const sections = daySections(view.tree)
      const expected = Array.from({ length: 5 }, (_, offset) => '2030-01-' + String(start + offset).padStart(2, '0'))
      assert.deepEqual(sections.map(section => new URL(section.link).searchParams.get('date')), expected)
      const empty = sections.find(section => new URL(section.link).searchParams.get('date') === '2030-01-12')
      if (empty) assert.ok(sectionTexts(empty).includes('暂无安排'))
      const missing = sections.find(section => new URL(section.link).searchParams.get('date') === '2030-01-16')
      if (missing) {
        assert.ok(sectionTexts(missing).includes('尚未同步'))
        assert.ok(!sectionTexts(missing).includes('暂无安排'))
      }
    }
    const limited = { ...snapshot([], [], settings, now), editorURL: feed.editorURL }
    const week = await render(limited, 'today', family, { at, systemVersion: '27.0' })
    assert.equal(week.texts.filter(value => value === '尚未同步').length, 4)
    assert.ok(!week.texts.includes('等待数据'))
  }
})

test('未知尺寸明确提示并保留安全编辑和刷新入口，App无尺寸默认大号', async () => {
  const feed = layoutFeed()
  for (const family of ['futureFamily', 'accessoryRectangular', null]) for (const param of ['today', 'deadline']) {
    const view = await render(feed, param, family)
    assert.ok(view.texts.includes('此组件尺寸暂不支持'))
    assert.ok(!view.texts.includes('五日安排'))
    assert.ok(!view.texts.some(value => ['今天', '明天'].includes(value) || /^\d{1,2} 周[一二三四五六日]$/.test(value)),
      '未知尺寸不能静默显示中号日期行')
    assert.ok(!daySections(view.tree).length, '不支持尺寸不生成五个日期行链接')
    assert.ok(!view.texts.includes('等待数据'), '尺寸不支持与数据读取失败是不同状态')
    assert.ok(view.urls.some(url => url.startsWith(feed.editorURL)))
    assert.equal(descendants(view.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
  }
  const app = await render(feed, 'today', null, { query: {}, at: new Date('2030-01-09T02:30:00Z') })
  assert.equal(app.previewFamily, 'large')
  assert.ok(!app.texts.includes('此组件尺寸暂不支持'))
  assert.deepEqual(visibleDailyCounts(app, feed).slice(0, 2), [4, 3])
  for (const unsafe of ['javascript:alert(1)', 'http://planner.example', 'https://user:password@planner.example']) {
    const invalid = await render({ ...feed, editorURL: unsafe }, 'today', 'futureFamily')
    assert.ok(!invalid.urls.some(url => url.startsWith(unsafe)), '未知尺寸也沿用编辑地址校验')
  }
})

test('所有已知尺寸使用自己的预览API，URL中的预览family不能覆盖实际widget家族', async () => {
  const feed = sizeCapacityFeed([8, 8, 4, 4, 4]), at = new Date('2030-01-09T02:30:00Z')
  for (const family of ['small', 'medium', 'large', 'extraLarge', 'extraLargePortrait']) {
    const preview = await render(feed, 'today', null, { query: { family }, at, systemVersion: '27.0' })
    assert.equal(preview.previewFamily, family)
    assert.ok(!preview.texts.includes('此组件尺寸暂不支持'))
    const widget = await render(feed, 'today', family, {
      query: { family: 'medium' }, runsInWidget: true, at, systemVersion: '27.0',
    })
    assert.equal(widget.previewFamily, undefined)
    assert.deepEqual(shownTitles(widget.tree, feed.days[0]), shownTitles(preview.tree, feed.days[0]))
  }
})

test('两种超大刷新原地重读，旧式打开刷新保留家族和日期截止参数', async () => {
  const feed = layoutFeed(), at = new Date('2030-01-09T02:30:00Z')
  for (const family of ['extraLarge', 'extraLargePortrait']) for (const param of ['today', 'deadline', 'tomorrow', '+2']) {
    const view = await render(feed, param, family, { at, systemVersion: '27.0' })
    assert.equal(descendants(view.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
    assert.ok(!view.urls.some(url => url.startsWith('scriptable:')))
    const legacy = await render(feed, param, family, { at, refreshAPI: 'legacy', systemVersion: '27.0' })
    const link = legacy.urls.find(url => url.startsWith('scriptable:'))
    assert.ok(link)
    const query = Object.fromEntries(new URL(link).searchParams)
    assert.equal(query.family, family)
    assert.equal(query.widgetParameter, param)
    const opened = await render(feed, '', null, { query, at, refreshAPI: 'legacy', systemVersion: '27.0' })
    assert.equal(opened.previewFamily, family)
    assert.deepEqual(opened.texts, legacy.texts)
  }
  const updated = structuredClone(feed)
  updated.days[0].events[1].title = '重新读取的超大课程'
  for (const family of ['extraLarge', 'extraLargePortrait']) {
    const rerun = await render(updated, 'today', family, { at, systemVersion: '27.0', widgetAction: { id: 'dayfold-refresh' } })
    assert.ok(rerun.texts.includes('重新读取的超大课程'))
    const error = await render(null, 'today', family, { systemVersion: '27.0', cloudText: null })
    assert.ok(error.texts.includes('等待数据'))
    assert.equal(descendants(error.tree).filter(node => node.action?.id === 'dayfold-refresh').length, 1)
  }
})

test('App缺少新预览API时布局和预览一起降为普通大号，真实widget不受预览API影响', async () => {
  const feed = sizeCapacityFeed([8, 8, 6, 6, 6]), at = new Date('2030-01-09T02:30:00Z')
  const standard = await render(feed, 'today', 'large', { at })
  for (const family of ['extraLarge', 'extraLargePortrait']) {
    const fallback = await render(feed, 'today', null, {
      query: { family }, at, missingPreviewFamilies: [family], systemVersion: '17.0',
    })
    assert.equal(fallback.previewFamily, 'large')
    assert.deepEqual(fallback.canvas, standard.canvas)
    assert.deepEqual(fallback.texts, standard.texts)
    const widget = await render(feed, 'today', family, { at, missingPreviewFamilies: [family] })
    assert.equal(widget.previewFamily, undefined)
    assert.ok(visibleDailyCounts(widget, feed)[2] > 2)
  }
})

test('超大尺寸弱化待确认标题时间标签，终态仍保留明确状态与最后排序', async () => {
  const options = { at: new Date('2030-01-09T02:30:00Z'), systemVersion: '27.0' }
  for (const family of ['extraLarge', 'extraLargePortrait']) for (const kind of ['task', 'event']) for (const appearance of ['light', 'dark']) {
    const feed = tentativeFeed(kind), view = await render(feed, 'today', family, { ...options, appearance })
    const item = kind === 'task' ? feed.days[0].tasks[0] : feed.days[0].events[0]
    const time = timeNode(view, kind === 'task' ? '13:00' : '10:00–11:00')
    const label = descendants(view.tree).find(node => node.kind === 'text' && node.text === '待确认')
    assert.ok(label && time && titleNode(view.tree, item.title))
    for (const node of [titleNode(view.tree, item.title), time])
      assert.ok(effectiveTextOpacity(node) >= 0.5 && effectiveTextOpacity(node) <= 0.55)
    assert.equal(titleNode(view.tree, item.title).font.weight, 'regular')
    assert.ok(effectiveTextOpacity(label) >= 0.68 && effectiveTextOpacity(label) > effectiveTextOpacity(time) + 0.1)
    assert.ok(view.urls.some(url => url.startsWith(feed.editorURL)))
    for (const [status, caption] of [['completed', '已完成'], ['cancelled', '已取消']]) {
      const terminalFeed = structuredClone(feed)
      const terminal = kind === 'task' ? terminalFeed.days[0].tasks[0] : terminalFeed.days[0].events[0]
      terminal.status = status
      const ended = await render(terminalFeed, 'today', family, { ...options, appearance })
      const section = daySections(ended.tree)[0]
      assert.equal(shownTitles(section, terminalFeed.days[0]).at(-1), terminal.title)
      assert.equal(effectiveTextOpacity(titleNode(section, terminal.title)), 1)
      assert.ok(sectionTexts(section).includes(caption))
      assert.ok(!sectionTexts(section).includes('待确认'))
    }
  }
})

test('超大截止区分时间余量和工作完成，旧摘要、空态和缓存继续兼容', async () => {
  const feed = layoutFeed()
  feed.deadlines = [
    { title: '已过期材料', dueAt: '2030-01-08T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 40 },
    { title: '明日课程材料', dueAt: '2030-01-10T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 10 },
    { title: '下周课程练习', dueAt: '2030-01-13T16:00:00Z', startAt: '2030-01-01T16:00:00Z', progress: 80 },
  ]
  const before = structuredClone(feed)
  for (const family of ['extraLarge', 'extraLargePortrait']) {
    const view = await render(feed, 'deadline', family, { systemVersion: '27.0' })
    assert.ok(feed.deadlines.every(task => view.texts.includes(task.title)))
    assert.ok(view.texts.some(value => value.startsWith('逾期 ')))
    assert.ok(view.texts.includes('时间剩余 0%'))
    assert.ok(view.texts.includes('完成 40%'))
    assert.ok(!view.texts.some(value => /时间剩余.*完成/.test(value)))
    const cached = await render(null, 'deadline', family, { cloudText: null, localFiles: view.localFiles, systemVersion: '27.0' })
    assert.ok(cached.texts.some(value => value.startsWith('缓存 · ')))
    assert.ok(cached.texts.includes('明日课程材料'))
    const empty = await render({ ...feed, deadlines: [] }, 'deadline', family, { systemVersion: '27.0' })
    assert.ok(empty.texts.includes('暂无截止任务'))
    assert.ok(!empty.texts.includes('等待数据'))
  }
  assert.deepEqual(feed, before)
})

test('截止导出扩大到六项并附真实总数，仅包括有效任务及显示必需字段', () => {
  const tasks = Array.from({ length: 10 }, (_, index) => ({
    id: 'private-task-' + index, title: '截止任务' + index, status: index === 8 ? 'completed' : index === 9 ? 'cancelled' : 'todo',
    dueAt: '2030-01-' + String(10 + index).padStart(2, '0') + 'T18:00:00+08:00',
    createdAt: '2030-01-01T08:00:00+08:00', progress: index * 10,
    description: 'private-note-' + index, tags: ['private-tag'],
  }))
  const before = structuredClone(tasks)
  for (const rangeDays of [1, 7]) {
    const feed = snapshot(tasks, [], settings, now, rangeDays)
    assert.equal(feed.deadlines.length, 6)
    assert.equal(feed.deadlineCount, 8)
    assert.deepEqual(feed.deadlines.map(task => task.title), tasks.slice(0, 6).map(task => task.title))
    assert.ok(feed.deadlines.every(task => Object.keys(task).sort().join(',') === 'dueAt,progress,startAt,title'))
    assert.ok(!JSON.stringify(feed.deadlines).includes('private-'))
    assert.ok(!feed.deadlines.some(task => ['截止任务8', '截止任务9'].includes(task.title)))
  }
  assert.deepEqual(tasks, before)
})

function deadlineCapacityFeed() {
  const feed = layoutFeed()
  feed.deadlines = Array.from({ length: 6 }, (_, index) => ({
    title: '容量截止' + (index + 1), dueAt: '2030-01-' + String(10 + index).padStart(2, '0') + 'T18:00:00+08:00',
    startAt: '2030-01-01T08:00:00+08:00', progress: index * 10,
  }))
  feed.deadlineCount = 8
  return feed
}

test('截止各尺寸使用独立可读容量，超大显示更多任务并按真实总数保留余量', async () => {
  const feed = deadlineCapacityFeed(), before = structuredClone(feed)
  for (const [family, wanted] of [['small', 1], ['large', 3], ['extraLargePortrait', 5], ['extraLarge', 6]]) {
    const view = await render(feed, 'deadline', family, { systemVersion: '27.0' })
    assert.deepEqual(feed.deadlines.filter(task => view.texts.includes(task.title)).map(task => task.title),
      feed.deadlines.slice(0, wanted).map(task => task.title))
    if (['extraLargePortrait', 'extraLarge'].includes(family))
      assert.ok(view.texts.some(value => value.includes('+' + (feed.deadlineCount - wanted))),
        '超大余量包括摘要未下发的任务，不能只按本地数组计数')
    else {
      assert.equal(view.texts.some(value => value.includes('项 · 点按查看')), false,
        '标准尺寸不增加挤占卡片和页脚的余量行')
      if (family === 'large') assert.ok(view.texts.includes(feed.deadlineCount + ' 项'), '大号标题使用真实总数')
    }
    assert.ok(!view.texts.includes('等待数据'))
  }
  assert.deepEqual(feed, before)
})

test('不合法截止总数不能覆盖已验证缓存，旧摘要缺省总数字段继续有效', async () => {
  const feed = deadlineCapacityFeed()
  const primed = await render(feed, 'deadline', 'extraLargePortrait', { systemVersion: '27.0' })
  const originalCache = new Map(primed.localFiles)
  for (const deadlineCount of [-1, 0, 5, 6.5, '8', null]) {
    const cachedFiles = new Map(originalCache)
    const invalid = await render({ ...feed, deadlineCount }, 'deadline', 'extraLargePortrait', {
      localFiles: cachedFiles, systemVersion: '27.0',
    })
    assert.ok(invalid.texts.some(value => value.startsWith('缓存 · ')), '损坏的截止总数必须回退已验证摘要')
    assert.ok(invalid.texts.includes('容量截止1'))
    assert.deepEqual(invalid.localFiles, originalCache, '无效新摘要不得覆盖完整缓存')
    assert.equal(invalid.cacheWrites.length, 0)
    const uncached = await render({ ...feed, deadlineCount }, 'deadline', 'extraLargePortrait', { systemVersion: '27.0' })
    assert.ok(uncached.texts.includes('等待数据'))
  }
  const legacy = structuredClone(feed)
  delete legacy.deadlineCount
  const supported = await render(legacy, 'deadline', 'extraLargePortrait', { systemVersion: '27.0' })
  assert.ok(!supported.texts.includes('等待数据'))
  assert.ok(supported.texts.includes('容量截止1'))
})

function widgetEnvironment(t) {
  for (const key of ['PLANNER_WIDGET_API_URL', 'PLANNER_WIDGET_TOKEN', 'PLANNER_PUBLIC_ORIGIN']) {
    const previous = process.env[key]
    delete process.env[key]
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
}
const orderedFeed = (revision, syncGeneration, extra = {}) => ({
  ...snapshot(rawTasks, rawEvents, settings, now, 7),
  producer: 'synthetic-mac', sourceId: 'source-a', revision, syncGeneration, ...extra,
})

test('HTTPS来源A的100版不会压制来源B的1版，地址及令牌只留在Mac私有状态', async t => {
  widgetEnvironment(t)
  const f = await fixture(t)
  await mkdir(f.dir)
  const requests = []
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  process.env.PLANNER_WIDGET_API_URL = 'https://source-a.example/api/v1/'
  process.env.PLANNER_WIDGET_TOKEN = 'synthetic-token-not-for-icloud'
  globalThis.fetch = async (url, options) => {
    requests.push(url)
    assert.equal(options.redirect, 'error')
    const isA = url.startsWith('https://source-a.example/')
    return { status: 200, ok: true, json: async () => ({
      revision: isA ? 100 : 1, updatedAt: now.toISOString(), settings,
      tasks: [{ ...rawTasks[0], title: isA ? '来源A任务' : '来源B任务' }], events: [],
    }) }
  }
  await f.mode('enable-week')
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  const a = await read()
  process.env.PLANNER_WIDGET_API_URL = 'https://source-b.example/api/v1'
  const result = await f.mode('sync'), b = await read()
  assert.equal(result.pending, false)
  assert.equal(b.revision, 1)
  assert.equal(b.deadlines[0].title, '来源B任务')
  assert.notEqual(b.sourceId, a.sourceId)
  assert.equal(b.producer, a.producer)
  assert.ok(b.syncGeneration > a.syncGeneration)
  assert.match(b.sourceId, /^[a-f0-9-]{36}$/)
  assert.deepEqual(requests, ['https://source-a.example/api/v1/workspace', 'https://source-b.example/api/v1/workspace'])
  for (const file of ['dayfold-widget-v1.json', '时序日程.js']) {
    const content = await readFile(join(f.dir, file), 'utf8')
    assert.ok(!content.includes('source-a.example') && !content.includes('source-b.example'))
    assert.ok(!content.includes(process.env.PLANNER_WIDGET_TOKEN))
  }
  const db = new DatabaseSync(join(f.dataDir, 'scriptable-sync.sqlite'), { readOnly: true })
  try { assert.equal(db.prepare('SELECT sourceKey FROM config').get().sourceKey, 'https://source-b.example/api/v1') }
  finally { db.close() }
  const phoneA = await render(a)
  await render(b, 'deadline', 'large', { localFiles: phoneA.localFiles })
  const lateA = await render(a, 'deadline', 'large', { localFiles: phoneA.localFiles })
  assert.ok(lateA.texts.includes('来源B任务') && !lateA.texts.includes('来源A任务'))
})

test('切换来源在取数前撤销旧请求，迟到成功或失败不能覆盖新摘要及诊断', async t => {
  widgetEnvironment(t)
  const f = await fixture(t)
  await mkdir(f.dir)
  const feed = revision => ({ ...snapshot(rawTasks, rawEvents, settings, now, 7), revision })
  process.env.PLANNER_WIDGET_API_URL = 'https://source-a.example/api/v1'
  await run('enable-week', { ...f.opts, fetchData: async () => feed(100) })
  let finishOld
  const old = run('sync', { ...f.opts, fetchData: () => new Promise(resolve => { finishOld = resolve }) })
  process.env.PLANNER_WIDGET_API_URL = 'https://source-b.example/api/v1'
  await assert.rejects(run('sync', { ...f.opts, fetchData: async () => { throw Error('synthetic outage') } }), /synthetic outage/)
  const db = new DatabaseSync(join(f.dataDir, 'scriptable-sync.sqlite'), { readOnly: true })
  const readError = () => db.prepare('SELECT lastError FROM export_state').get().lastError
  try {
    const failure = readError()
    assert.ok(failure)
    finishOld(feed(101))
    assert.match((await old).message, /设置已变更/)
    assert.equal(readError(), failure, '撤销的A请求不能清掉B的失败诊断')
    await run('sync', { ...f.opts, fetchData: async () => feed(1) })
    const published = await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8')
    let rejectB
    const delayedB = run('sync', { ...f.opts, fetchData: () => new Promise((_resolve, reject) => { rejectB = reject }) })
    process.env.PLANNER_WIDGET_API_URL = 'https://source-c.example/api/v1'
    await run('sync', { ...f.opts, fetchData: async () => feed(0) })
    const c = await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8')
    rejectB(Error('late B failure'))
    await assert.rejects(delayedB, /late B failure/)
    assert.notEqual(c, published)
    assert.equal(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'), c)
    assert.equal(readError(), null, '撤销的B失败不能污染C的成功诊断')
  } finally { db.close() }
})

test('同源回退或失去revision明确等待；disable后重新开启可显式重置来源身份', async t => {
  widgetEnvironment(t)
  const f = await fixture(t)
  await mkdir(f.dir)
  const base = snapshot(rawTasks, rawEvents, settings, now, 7)
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  await run('enable-week', { ...f.opts, fetchData: async () => ({ ...base, revision: 100 }) })
  const original = await read()
  for (const fresh of [{ ...base, revision: 1 }, base]) {
    const result = await run('enable-week', { ...f.opts, fetchData: async () => fresh })
    assert.equal(result.pending, true)
    assert.match(result.message, /较旧或未知.*先关闭同步再重新开启/)
    assert.ok(!result.message.includes('已同步今天起七天'))
    assert.equal((await read()).revision, 100)
  }
  // Explicit reset also works if disable could not immediately clean the drive.
  const hidden = f.dir + '-unavailable'
  await rename(f.dir, hidden)
  assert.equal((await f.mode('disable')).cleanupPending, true)
  await rename(hidden, f.dir)
  assert.equal((await run('enable-week', { ...f.opts, fetchData: async () => ({ ...base, revision: 1 }) })).pending, false)
  const reset = await read()
  assert.equal(reset.revision, 1)
  assert.notEqual(reset.sourceId, original.sourceId)
  assert.ok(reset.syncGeneration > original.syncGeneration)
})

test('缩小范围及撤销编辑入口在取数失败前发布控制版本，迟到旧请求不能恢复', async t => {
  widgetEnvironment(t)
  process.env.PLANNER_PUBLIC_ORIGIN = 'https://editor.example'
  const f = await fixture(t)
  await mkdir(f.dir)
  const feed = { ...snapshot(rawTasks, rawEvents, settings, now, 7), revision: 10 }
  await run('enable-week', { ...f.opts, fetchData: async () => feed })
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  const week = await read()
  let finishOld
  const old = run('sync', { ...f.opts, fetchData: () => new Promise(resolve => { finishOld = resolve }) })
  delete process.env.PLANNER_PUBLIC_ORIGIN
  await assert.rejects(run('enable', { ...f.opts, fetchData: async () => { throw Error('synthetic offline') } }), /synthetic offline/)
  const reduced = await read()
  assert.equal(reduced.sourceId, week.sourceId)
  assert.equal(reduced.revision, week.revision)
  assert.equal(reduced.at, week.at)
  assert.ok(reduced.syncGeneration > week.syncGeneration)
  assert.equal(reduced.days, undefined)
  assert.equal(reduced.editorURL, undefined)
  finishOld({ ...feed, revision: 11 })
  await old
  assert.deepEqual(await read(), reduced)
  const primed = await render(week)
  await render(reduced, 'today', 'medium', { localFiles: primed.localFiles })
  const lateWeek = await render(week, 'today', 'medium', { localFiles: primed.localFiles })
  const cached = JSON.parse([...lateWeek.localFiles.values()][0])
  assert.equal(cached.days, undefined)
  assert.equal(cached.editorURL, undefined)
  assert.ok(!lateWeek.urls.some(url => url.startsWith('https://editor.example')))
})

test('仅撤销编辑入口也推进控制版本，低revision响应不能复活链接或业务旧数据', async t => {
  widgetEnvironment(t)
  process.env.PLANNER_PUBLIC_ORIGIN = 'https://editor.example'
  const f = await fixture(t)
  await mkdir(f.dir)
  const feed = { ...snapshot(rawTasks, rawEvents, settings, now, 7), revision: 10 }
  await run('enable-week', { ...f.opts, fetchData: async () => feed })
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  const before = await read()
  delete process.env.PLANNER_PUBLIC_ORIGIN
  const result = await run('sync', { ...f.opts, fetchData: async () => ({ ...feed, revision: 9 }) })
  const after = await read()
  assert.equal(result.pending, true)
  assert.equal(after.revision, 10)
  assert.equal(after.days.length, 7)
  assert.equal(after.editorURL, undefined)
  assert.ok(after.syncGeneration > before.syncGeneration)
})

test('手机同源低revision、未知revision及同revision旧时间均不能替换新缓存', async () => {
  const latest = orderedFeed(10, 5)
  const first = await render(latest)
  const original = [...first.localFiles.values()][0]
  for (const stale of [
    orderedFeed(9, 5, { at: new Date(now.valueOf() + 60000).toISOString() }),
    orderedFeed(9, 6),
    orderedFeed(10, 5, { at: new Date(now.valueOf() - 60000).toISOString() }),
    orderedFeed(undefined, 5),
  ]) {
    const view = await render(stale, 'today', 'medium', { localFiles: first.localFiles })
    assert.ok(view.texts.some(text => text.startsWith('缓存 · ')))
    assert.equal(view.cacheWrites.length, 0)
    assert.equal([...view.localFiles.values()][0], original)
  }
  const higher = orderedFeed(11, 5, { at: new Date(now.valueOf() - 60000).toISOString() })
  await render(higher, 'today', 'medium', { localFiles: first.localFiles })
  assert.equal(JSON.parse([...first.localFiles.values()][0]).revision, 11)
})

test('手机来源切换用发布代次排序，旧源较高revision及legacy云副本不覆盖新版缓存', async () => {
  const a = orderedFeed(100, 5)
  const first = await render(a)
  const b = orderedFeed(1, 6, { sourceId: 'source-b', at: new Date(now.valueOf() - 60000).toISOString() })
  const fresh = await render(b, 'today', 'medium', { localFiles: first.localFiles })
  assert.equal(fresh.cacheWrites.length, 1)
  for (const late of [a, { ...a, syncGeneration: 6 },
    { ...snapshot(rawTasks, rawEvents, settings, now, 7), producer: a.producer, revision: 200 }]) {
    const view = await render(late, 'today', 'medium', { localFiles: first.localFiles })
    assert.ok(view.texts.some(text => text.startsWith('缓存 · ')))
    assert.equal(JSON.parse([...view.localFiles.values()][0]).sourceId, 'source-b')
  }
  const removed = await render(null, 'today', 'medium', { exists: false, localFiles: first.localFiles })
  assert.equal(removed.localFiles.size, 0)
})

test('legacy摘要可首次读取并升级；绑定脚本只接受所属Mac的云包和缓存', async () => {
  const legacy = { ...snapshot(rawTasks, rawEvents, settings, now, 7), producer: 'synthetic-mac', revision: 100 }
  const first = await render(legacy)
  const upgraded = orderedFeed(1, 1)
  await render(upgraded, 'today', 'medium', { localFiles: first.localFiles })
  assert.equal(JSON.parse([...first.localFiles.values()][0]).revision, 1)
  const own = await render(upgraded, 'today', 'medium', { producer: 'synthetic-mac' })
  const foreign = { ...upgraded, producer: 'old-mac', syncGeneration: 999 }
  const fallback = await render(foreign, 'today', 'medium', { producer: 'synthetic-mac', localFiles: own.localFiles })
  assert.ok(fallback.texts.some(text => text.startsWith('缓存 · ')))
  const foreignCache = await render(foreign)
  const rejected = await render(foreign, 'today', 'medium', { producer: 'synthetic-mac', localFiles: foreignCache.localFiles })
  assert.ok(rejected.texts.includes('等待数据'))
  assert.ok(!rejected.texts.includes('整理讲义'))
})

test('恢复旧同步状态后显式重开吸收云端计数高水位，手机可接受新的低revision源', async t => {
  widgetEnvironment(t)
  const f = await fixture(t)
  await mkdir(f.dir)
  const feed = revision => ({ ...snapshot(rawTasks, rawEvents, settings, now, 7), revision })
  await run('enable-week', { ...f.opts, fetchData: async () => feed(1) })
  const stateFile = join(f.dataDir, 'scriptable-sync.sqlite')
  const backup = await readFile(stateFile)
  for (let revision = 2; revision <= 5; revision++)
    await run('sync', { ...f.opts, fetchData: async () => feed(revision) })
  const read = async () => JSON.parse(await readFile(join(f.dir, 'dayfold-widget-v1.json'), 'utf8'))
  const latest = await read(), phone = await render(latest)
  await writeFile(stateFile, backup)
  await f.mode('disable')
  await run('enable-week', { ...f.opts, fetchData: async () => feed(1) })
  const reset = await read()
  assert.notEqual(reset.sourceId, latest.sourceId)
  assert.ok(reset.syncGeneration > latest.syncGeneration)
  await render(reset, 'today', 'medium', { localFiles: phone.localFiles })
  assert.equal(JSON.parse([...phone.localFiles.values()][0]).revision, 1)
})

test('云端迟到legacy九版不能成为撤权基底，API失败仍保留已知十版日程并移除范围和链接', async t => {
  widgetEnvironment(t)
  process.env.PLANNER_PUBLIC_ORIGIN = 'https://editor.example'
  const latestEvent = { ...rawEvents[0], title: '最新十版日程' }
  const fresh = { ...snapshot(rawTasks, [latestEvent], settings, now, 7), revision: 10 }
  const f = await fixture(t, async () => fresh)
  await mkdir(f.dir)
  await f.mode('enable-week')
  const file = join(f.dir, 'dayfold-widget-v1.json')
  const latest = JSON.parse(await readFile(file, 'utf8'))
  const phone = await render(latest, 'today', 'medium', { producer: latest.producer })
  const legacy = { ...snapshot(rawTasks, [{ ...latestEvent, title: '旧九版日程' }], settings, now, 7),
    revision: 9, producer: latest.producer, editorURL: latest.editorURL }
  await writeFile(file, JSON.stringify(legacy))
  delete process.env.PLANNER_PUBLIC_ORIGIN
  await assert.rejects(run('enable', { ...f.opts, fetchData: async () => { throw Error('synthetic offline') } }), /synthetic offline/)
  const reduced = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(reduced.revision, 10)
  assert.equal(reduced.sourceId, latest.sourceId)
  assert.equal(reduced.events[0].title, '最新十版日程')
  assert.equal(reduced.days, undefined)
  assert.equal(reduced.editorURL, undefined)
  assert.ok(reduced.syncGeneration > latest.syncGeneration)
  const shown = await render(reduced, 'today', 'medium', { producer: reduced.producer, localFiles: phone.localFiles })
  assert.ok(shown.texts.includes('最新十版日程'))
  const stale = await render(legacy, 'today', 'medium', { producer: reduced.producer, localFiles: phone.localFiles })
  assert.ok(stale.texts.includes('最新十版日程') && !stale.texts.includes('旧九版日程'))
  const cached = JSON.parse([...phone.localFiles.values()][0])
  assert.equal(cached.revision, 10)
  assert.equal(cached.days, undefined)
  assert.equal(cached.editorURL, undefined)
})

test('云副本也落后手机缓存时，明确关闭重开旋转脚本owner而不猜测跨发布者计数', async t => {
  widgetEnvironment(t)
  const f = await fixture(t)
  await mkdir(f.dir)
  const feed = revision => ({ ...snapshot(rawTasks, rawEvents, settings, now, 7), revision })
  await run('enable-week', { ...f.opts, fetchData: async () => feed(1) })
  const stateFile = join(f.dataDir, 'scriptable-sync.sqlite'), file = join(f.dir, 'dayfold-widget-v1.json')
  const backupState = await readFile(stateFile), backupCloud = await readFile(file, 'utf8')
  for (let revision = 2; revision <= 5; revision++)
    await run('sync', { ...f.opts, fetchData: async () => feed(revision) })
  const latest = JSON.parse(await readFile(file, 'utf8'))
  const phone = await render(latest, 'today', 'medium', { producer: latest.producer })
  await writeFile(stateFile, backupState)
  await writeFile(file, backupCloud)
  await f.mode('disable')
  await run('enable-week', { ...f.opts, fetchData: async () => feed(1) })
  const reset = JSON.parse(await readFile(file, 'utf8'))
  assert.notEqual(reset.producer, latest.producer)
  assert.ok(reset.syncGeneration < latest.syncGeneration, '此fixture故意让手机计数高于可见Mac和云端')
  const script = await readFile(join(f.dir, '时序日程.js'), 'utf8')
  assert.ok(script.includes('const dayfoldProducer = ' + JSON.stringify(reset.producer)))
  await render(reset, 'today', 'medium', { producer: reset.producer, localFiles: phone.localFiles })
  const late = await render(latest, 'today', 'medium', { producer: reset.producer, localFiles: phone.localFiles })
  const cached = JSON.parse([...late.localFiles.values()][0])
  assert.equal(cached.producer, reset.producer)
  assert.equal(cached.revision, 1)
})

test('私有摘要状态在既有0755目录和0644旧文件中升级前先收紧为0600', async t => {
  widgetEnvironment(t)
  const f = await fixture(t, async () => orderedFeed(1, 1))
  await mkdir(f.dir)
  await chmod(f.dataDir, 0o755)
  const file = join(f.dataDir, 'scriptable-sync.sqlite')
  await writeFile(file, '')
  await chmod(file, 0o644)
  await f.mode('enable-week')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const db = new DatabaseSync(file, { readOnly: true })
  try { assert.ok(JSON.parse(db.prepare('SELECT lastFeed FROM config').get().lastFeed).sourceId) }
  finally { db.close() }
})
