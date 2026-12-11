import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Flag,
  Folder,
  Inbox,
  Layers,
  LayoutDashboard,
  Menu,
  Plus,
  Search,
  Settings as Cog,
  SquareCheck,
  SunMoon,
  WandSparkles,
  X,
  RefreshCw,
} from 'lucide-react'
import {
  active,
  api,
  ApiError,
  dayOf,
  errorText,
  readPage,
  shortDay,
  startOfDay,
  toISO,
  pad,
  timeOf,
  type Page,
  type Editor,
  type Task,
  type Settings,
  type CalendarEvent,
} from './model'
import { interpret, suggestsLinkedTask } from './quick'
import { TasksScreen } from './dashboard'
import { Dashboard } from './overview'
import { CalendarScreen, MiniCalendar } from './calendar'
import EditForm, { Dialog } from './editors'
import { Deadlines, Projects, SettingsScreen, Login } from './screens'
import { SchedulePlanner } from './extras'
import './styles.css'
import type { AIConfigState } from './status-labels'
import { readWidgetLink } from './deep-link'

const navigation = [
  { id: 'today', name: '今日总览', icon: LayoutDashboard },
  { id: 'inbox', name: '收集箱', icon: Inbox },
  { id: 'calendar', name: '日历', icon: CalendarDays },
  { id: 'tasks', name: '全部任务', icon: SquareCheck },
  { id: 'deadlines', name: '截止看板', icon: Flag },
  { id: 'projects', name: '项目', icon: Folder },
] as const
const pageLabel = (p: Page) =>
  navigation.find((n) => n.id === p)?.name || '设置'
const defaultSettings: Settings = {
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  urgentDays: 3,
  theme: 'system',
}
type Dataset = { tasks: Task[]; events: CalendarEvent[]; settings: Settings; revision?: number }
type SyncStatus = {
  revision: number
  updatedAt: string | null
  export: { enabled: boolean | null; state: 'unknown' | 'pending' | 'exported' | 'error' | 'waiting' | 'disabled'; exportedRevision?: number; exportedAt?: string; lastError?: string }
  phone: { state: 'unknown' }
  homeScreen: { state: 'unknown' }
}

function App() {
  const widgetEntry = useRef(readWidgetLink(location.search))
  const [auth, setAuth] = useState<'loading' | 'yes' | 'no'>('loading'),
    [error, setError] = useState('')
  const [data, setData] = useState<Dataset>({
      tasks: [],
      events: [],
      settings: defaultSettings,
    }),
    [aiConfig, setAIConfig] = useState<AIConfigState>('checking')
  const [lastRead, setLastRead] = useState<number | null>(null),
    [reading, setReading] = useState(false),
    [committed, setCommitted] = useState(false),
    [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null)
  const latestReload = useRef<Promise<void> | null>(null)
  const confirmedRevision = useRef(0), readRevision = useRef(0)
  type QuickWrite = { path: string; body: object; key: string; version?: number; label: string }
  const pendingQuickWrite = useRef<QuickWrite | null>(null), quickWriting = useRef(false)
  const [quickUnknown, setQuickUnknown] = useState(false)
  const [page, setPage] = useState<Page>(() => widgetEntry.current?.page || readPage()),
    [day, setDay] = useState(() => dayOf(Date.now(), defaultSettings.timezone)),
    [now, setNow] = useState(Date.now)
  const [mobile, setMobile] = useState(false),
    [editor, setEditor] = useState<Editor | null>(null),
    [formId, setFormId] = useState(0),
    [search, setSearch] = useState(false),
    [term, setTerm] = useState(''),
    [project, setProject] = useState('')
  const [quick, setQuick] = useState(''),
    [aiBusy, setAiBusy] = useState(false),
    [flash, setFlash] = useState(''),
    [menu, setMenu] = useState(false)
  const [settingsVisited, setSettingsVisited] = useState(false)
  const quickRef = useRef<HTMLInputElement>(null),
    order = useRef(0),
    firstLoad = useRef(true)
  const { tasks, events, settings } = data,
    zone = settings.timezone,
    today = dayOf(now, zone)
  const reload = useCallback((): Promise<void> => {
    const seq = ++order.current
    setReading(true)
    const pending = (async () => {
      try {
        const workspace = async (): Promise<Dataset> => {
          try {
            return await api<Dataset>('workspace')
          } catch (e) {
            // Compatibility is limited to an older server without this route.
            if (!(e instanceof ApiError) || e.status !== 404) throw e
            const [tasks, events, settings] = await Promise.all([
              api<Task[]>('tasks'), api<CalendarEvent[]>('events'), api<Settings>('settings'),
            ])
            return { tasks, events, settings }
          }
        }
        const [next, status] = await Promise.all([
          workspace(), api<SyncStatus>('sync-status').catch(() => null),
        ])
        if (seq !== order.current) {
          if (!latestReload.current)
            throw new ApiError('登录已过期，请重新登录。草稿仍保留在当前窗口。', 401, 'SESSION_EXPIRED')
          await latestReload.current
          return
        }
        const minimumRevision = Math.max(confirmedRevision.current, readRevision.current)
        if (minimumRevision > 0 && (next.revision === undefined || next.revision < minimumRevision))
          throw new ApiError('读到的工作台内容仍较旧，请重新读取。', 409, 'STALE_READ')
        if (next.revision !== undefined) readRevision.current = next.revision
        setData(next)
        setSyncStatus(status)
        setLastRead(Date.now())
        setCommitted(false)
        setError('')
        if (firstLoad.current) {
          const entry = widgetEntry.current
          setDay(entry?.day || dayOf(Date.now(), next.settings.timezone))
          if (entry) {
            setPage(entry.page)
            const url = new URL(location.href)
            url.searchParams.delete('view')
            url.searchParams.delete('date')
            url.hash = entry.page
            history.replaceState(history.state, '', url)
            widgetEntry.current = null
          }
          firstLoad.current = false
        }
      } catch (e) {
        if (seq !== order.current) {
          if (!latestReload.current)
            throw new ApiError('登录已过期，请重新登录。草稿仍保留在当前窗口。', 401, 'SESSION_EXPIRED')
          await latestReload.current
          return
        }
        setError(errorText(e))
        throw e
      } finally {
        if (seq === order.current) setReading(false)
      }
    })()
    latestReload.current = pending
    return pending
  }, [])
  const checkAIConfig = useCallback(async () => {
    setAIConfig('checking')
    try {
      const { available } = await api<{ available: boolean }>('language')
      setAIConfig(available ? 'configured' : 'unconfigured')
    } catch {
      setAIConfig('unknown')
    }
  }, [])
  useEffect(() => {
    if (auth === 'yes') void checkAIConfig()
  }, [auth, checkAIConfig])
  const initialize = useCallback(async () => {
    try {
      const { authenticated } = await api<{ authenticated: boolean }>('session')
      if (authenticated) {
        await reload()
        setAuth('yes')
      } else setAuth('no')
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [reload])
  useEffect(() => {
    void initialize()
    function expired() {
      order.current++
      latestReload.current = null
      setAuth('no')
      setData((previous) => ({ tasks: [], events: [], settings: previous.settings }))
      setSyncStatus(null)
      setSearch(false)
      setMenu(false)
      setMobile(false)
      setReading(false)
    }
    const didCommit = (event: Event) => {
      const revision = (event as CustomEvent<{ revision?: number }>).detail?.revision
      if (revision !== undefined && Number.isSafeInteger(revision) && revision >= 0)
        confirmedRevision.current = Math.max(confirmedRevision.current, revision)
      setCommitted(true)
    }
    window.addEventListener('session-expired', expired)
    window.addEventListener('workspace-committed', didCommit)
    return () => {
      window.removeEventListener('session-expired', expired)
      window.removeEventListener('workspace-committed', didCommit)
    }
  }, [initialize])
  useEffect(() => {
    if (auth !== 'yes') return
    let timer: number | undefined, inFlight = false, failures = 0, retryAfter = 0
    const sync = () => {
      if (document.hidden || inFlight || Date.now() < retryAfter) return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (document.hidden || inFlight) return
        inFlight = true
        void reload().then(() => { failures = 0; retryAfter = 0 }).catch(() => {
          failures++
          retryAfter = Date.now() + Math.min(60000, 1000 * 2 ** failures)
        }).finally(() => { inFlight = false })
      }, 80)
    }
    const local = location.hostname === 'localhost' || location.hostname.endsWith('.localhost') ||
      /^127\./.test(location.hostname) || location.hostname === '[::1]'
    const id = window.setInterval(sync, location.protocol === 'https:' && !local ? 60000 : 15000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(id)
      clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [auth, reload])
  useEffect(() => {
    if (auth === 'yes' && page === 'settings') setSettingsVisited(true)
  }, [auth, page])
  useEffect(() => {
    const h = () => {
      setPage(readPage())
      setMobile(false)
      setMenu(false)
    }
    addEventListener('hashchange', h)
    return () => removeEventListener('hashchange', h)
  }, [])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(id)
  }, [])
  const oldToday = useRef(today)
  useEffect(() => {
    if (day === oldToday.current && oldToday.current !== today) setDay(today)
    oldToday.current = today
  }, [today, day])
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])
  useEffect(() => {
    if (!flash) return
    const id = setTimeout(() => setFlash(''), 4000)
    return () => clearTimeout(id)
  }, [flash])
  function go(p: Page) {
    if (p !== 'tasks') setProject('')
    location.hash = p
    setPage(p)
    setMobile(false)
    setMenu(false)
    window.scrollTo(0, 0)
  }
  function open(e: Editor) {
    setMenu(false)
    setSearch(false)
    setEditor(e)
    setFormId((id) => id + 1)
  }
  function createTask() {
    open({ kind: 'task', value: project ? { project } : undefined })
  }
  function createEvent(d = day, hour?: number, t?: Partial<Task>) {
    const currentHour = Number(timeOf(now, zone).slice(0, 2))
    const h = hour ?? (d === today ? Math.min(23, currentHour + 1) : 9)
    const start = toISO(d + 'T' + pad(h) + ':00', zone)!
    open({
      kind: 'event',
      value: {
        title: t?.title || '',
        taskId: t?.id || null,
        startAt: start,
        endAt: new Date(Date.parse(start) + 3600000).toISOString(),
      },
    })
  }
  async function applyQuickWrite(current: QuickWrite) {
    if (quickWriting.current) return
    quickWriting.current = true
    pendingQuickWrite.current = current
    try {
      await api(current.path, 'PATCH', current.body, current.key, current.version)
      pendingQuickWrite.current = null
      setQuickUnknown(false)
      try { await reload(); setFlash(current.label) }
      catch { setFlash('已保存，网页更新待重试。请重新读取。') }
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || (quickUnknown && e.status === 401)) {
        setQuickUnknown(true)
        setFlash('保存结果待确认，请核实原请求。')
      } else {
        pendingQuickWrite.current = null
        setQuickUnknown(false)
        setFlash(errorText(e))
        if (e.status === 412) await reload().catch(() => {})
      }
    } finally { quickWriting.current = false }
  }
  async function toggle(t: Task) {
    if (pendingQuickWrite.current) { setFlash('请先核实上一次保存结果。'); return }
    await applyQuickWrite({ path: 'tasks/' + t.id,
      body: t.status === 'completed' ? { status: 'todo', progress: 0 } : { status: 'completed', progress: 100 },
      key: crypto.randomUUID(), version: t.version,
      label: t.status === 'completed' ? '已重新打开任务' : '已完成「' + t.title + '」' })
  }
  async function parseQuick(ai = false) {
    if (!quick.trim()) return
    try {
      let draft: Editor
      if (ai) {
        setAiBusy(true)
        draft = await api<Editor>('language/parse', 'POST', { text: quick })
        if (draft.kind === 'event')
          draft.linkNewTask = suggestsLinkedTask(draft.value?.title || quick)
      } else draft = interpret(quick, zone)
      open(draft)
    } catch (e) {
      setFlash(errorText(e))
    } finally {
      setAiBusy(false)
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (auth !== 'yes' || e.isComposing || editor || search) return
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.matches('input,textarea,select') ||
          e.target.isContentEditable)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setTerm('')
        setSearch(true)
      }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'n') {
          e.preventDefault()
          open({ kind: 'task' })
        } else if (e.key === '/') {
          e.preventDefault()
          quickRef.current?.focus()
        } else if (e.key === 'Escape') {
          setMobile(false)
          setMenu(false)
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [auth, editor, search])
  const create = () => (page === 'calendar' ? createEvent() : createTask())
  async function theme() {
    if (pendingQuickWrite.current) { setFlash('请先核实上一次保存结果。'); return }
    const dark = settings.theme === 'dark' ||
      (settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    await applyQuickWrite({ path: 'settings', body: { theme: dark ? 'light' : 'dark' }, key: crypto.randomUUID(), label: '外观已保存' })
  }
  const inbox = tasks.filter(
    (t) =>
      active(t) &&
      !t.project &&
      !t.startAt &&
      !t.dueAt &&
      !events.some((e) => e.taskId === t.id),
  )
  if (auth === 'loading')
    return (
      <main className="loading">
        <img src="/mark.svg" alt="" />
        <h2>{error || '正在打开工作台…'}</h2>
        {error && (
          <button className="btn" onClick={() => void initialize()}>
            重新连接
          </button>
        )}
      </main>
    )
  const results = [
    ...tasks.map((t) => ({
      id: t.id,
      title: t.title,
      editor: { kind: 'task', value: t } as Editor,
      label: '任务',
    })),
    ...events.map((e) => ({
      id: e.id,
      title: e.title,
      editor: { kind: 'event', value: e } as Editor,
      label: '日程 · ' + shortDay(dayOf(e.startAt, zone)),
    })),
  ]
    .filter((x) => x.title.toLowerCase().includes(term.trim().toLowerCase()))
    .slice(0, 50)
  const pageNotes: Record<Page, string> = {
    today: '按日期展开课程、日程和待确认约课。',
    inbox: '收集尚未安排时间或归入项目的任务。',
    tasks: '查看、整理和推进你的任务。',
    calendar: '安排工作时段，查看每天的时间分配。',
    deadlines: '追踪剩余时间与实际完成进度。',
    projects: '按项目查看任务和完成进度。',
    settings: '管理工作台偏好与连接。',
  }
  const readLabel = lastRead ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: zone }).format(lastRead) : '尚未读取'
  const exportLabels = { unknown: '摘要状态未知', pending: '摘要等待导出', exported: '摘要已导出到 Mac', error: '摘要导出未完成', waiting: '摘要等待导出', disabled: '摘要导出未开启' }
  return (
    <>
    {auth === 'no' && <Login done={async () => { await reload(); setAuth('yes') }} />}
    <div className="shell" hidden={auth !== 'yes'}>
      {mobile && (
        <button
          className="scrim"
          aria-label="关闭导航"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={'sidebar ' + (mobile ? 'show' : '')}>
        <button
          className="brand"
          onClick={() => {
            setDay(today)
            go('today')
          }}
        >
          <img src="/mark.svg" alt="" />
          <b>时序</b>
          <small>DAYBOOK</small>
        </button>
        <div className="workspace-tag">
          <div>
            <BookOpen size={17} />
          </div>
          <span>个人工作台</span>
        </div>
        <div className="nav-caption">工作空间</div>
        <nav>
          {navigation.map((n) => (
            <button
              key={n.id}
              aria-current={page === n.id ? 'page' : undefined}
              onClick={() => {
                setProject('')
                go(n.id)
              }}
            >
              <n.icon size={17} />
              <span>{n.name}</span>
              {n.id === 'inbox' && inbox.length > 0 && (
                <small>{inbox.length}</small>
              )}
            </button>
          ))}
        </nav>
        <MiniCalendar
          day={day}
          select={(d) => {
            setDay(d)
            go('calendar')
          }}
          today={today}
          events={events}
          zone={zone}
        />
        <div className="side-footer">
          <button
            onClick={() => go('settings')}
            aria-current={page === 'settings' ? 'page' : undefined}
          >
            <Cog size={17} />
            设置
          </button>
          <div className="identity">
            <div>我</div>
            <span>
              个人账户<small>私人工作空间</small>
            </span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <button
            className="icon-btn mob-only"
            aria-label="打开导航"
            onClick={() => setMobile(true)}
          >
            <Menu size={19} />
          </button>
          <div className="crumb">
            <Layers size={15} />
            <span>工作台</span>
            <ChevronRight size={12} />
            <b>{pageLabel(page)}</b>
          </div>
          <span className="spacer" />
          <button className={'read-status' + (error ? ' stale' : '')} onClick={() => go('settings')} aria-label="查看保存与同步状态">
            {committed ? '已保存，网页更新待重试' : reading ? '正在读取…' : error ? '连接待恢复' : '网页已更新'}
            <small>{readLabel}</small>
          </button>
          <button
            className="search-btn"
            onClick={() => {
              setSearch(true)
              setTerm('')
            }}
            aria-label="搜索工作台"
          >
            <Search size={15} />
            <span>搜索工作台</span>
            <kbd>⌘ K</kbd>
          </button>
          <span className="divider" />
          <button
            className="icon-btn"
            aria-label="切换外观"
            onClick={() => void theme()}
          >
            <SunMoon size={18} />
          </button>
        </header>
        <main
          className={'content' + (page === 'today' ? ' overview-content' : '')}
        >
          <div className="view-heading">
            <div>
              <h1>{page === 'today' ? '接下来的安排' : pageLabel(page)}</h1>
              <p>{pageNotes[page]}</p>
            </div>
            {page !== 'settings' && (
              <div className="new-control">
                <button onClick={create}>
                  <Plus size={16} />
                  {page === 'calendar' ? '新建日程' : '新建任务'}
                </button>
                <button
                  aria-label="更多新建选项"
                  aria-expanded={menu}
                  onClick={() => setMenu(!menu)}
                >
                  <ChevronDown size={14} />
                </button>
                {menu && (
                  <>
                    <button
                      className="menu-backdrop"
                      aria-label="关闭菜单"
                      onClick={() => setMenu(false)}
                    />
                    <div className="new-menu">
                      <button onClick={createTask}>
                        <SquareCheck size={15} />
                        新建任务<kbd>N</kbd>
                      </button>
                      <button onClick={() => createEvent()}>
                        <CalendarDays size={15} />
                        新建日程
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {quickUnknown && <div className="notice conflict" role="alert"><span>保存结果待确认，原请求已保留在当前窗口。</span><button className="btn" onClick={() => { if (pendingQuickWrite.current) void applyQuickWrite(pendingQuickWrite.current) }}>核实并重试保存</button></div>}
          {error && (
            <div className="notice conflict" role="alert">
              <span>{committed ? '已保存，网页更新待重试。' : lastRead ? '连接暂不可用，正在显示上次读取的内容。' : ''}{error}</span>
              <button
                className="text-btn"
                onClick={() =>
                  void reload().catch(() => {})
                }
              >
                <RefreshCw size={14} />
                重新读取
              </button>
            </div>
          )}
          {page !== 'settings' && (
            <form
              className="quick-add"
              onSubmit={(e) => {
                e.preventDefault()
                void parseQuick()
              }}
            >
              <WandSparkles size={17} />
              <input
                ref={quickRef}
                aria-label="快捷录入"
                value={quick}
                onChange={(e) => setQuick(e.target.value)}
                placeholder="快速记录，例如「十天内完成课程设计」"
              />
              {aiConfig === 'configured' && (
                <button
                  type="button"
                  disabled={!quick.trim() || aiBusy}
                  onClick={() => void parseQuick(true)}
                >
                  {aiBusy ? '解析中…' : 'AI 解析'}
                </button>
              )}
              <button
                disabled={!quick.trim()}
                title="解析并预览"
                aria-label="解析并预览"
              >
                <CornerDownLeft size={15} />
              </button>
            </form>
          )}
          {page === 'today' && (
            <Dashboard
              day={day}
              select={setDay}
              now={now}
              settings={settings}
              tasks={tasks}
              events={events}
              editTask={(t) => open({ kind: 'task', value: t })}
              editEvent={(e) => open({ kind: 'event', value: e })}
              createTask={(selectedDay) =>
                open({
                  kind: 'task',
                  value: {
                    startAt:
                      selectedDay === today
                        ? new Date().toISOString()
                        : startOfDay(selectedDay, zone),
                  },
                })
              }
              createEvent={(selectedDay) => createEvent(selectedDay)}
              go={go}
              toggle={(t) => void toggle(t)}
            />
          )}
          {(page === 'tasks' || page === 'inbox') && (
            <TasksScreen
              key={page}
              allTasks={tasks}
              tasks={page === 'inbox' ? inbox : tasks}
              zone={zone}
              inbox={page === 'inbox'}
              create={createTask}
              edit={(t) => open({ kind: 'task', value: t })}
              toggle={(t) => void toggle(t)}
              refresh={reload}
              fail={setFlash}
              project={project}
              onProject={setProject}
            />
          )}
          {page === 'calendar' && (
            <CalendarScreen
              day={day}
              change={setDay}
              today={today}
              zone={zone}
              events={events}
              edit={(e, note) => open({ kind: 'event', value: e, note })}
              create={createEvent}
              planner={
                <SchedulePlanner
                  timezone={zone}
                  suspended={auth !== 'yes'}
                  tasks={tasks}
                  events={events}
                  onSaved={reload}
                />
              }
            />
          )}
          {page === 'deadlines' && (
            <Deadlines
              tasks={tasks}
              settings={settings}
              now={now}
              edit={(t) => open({ kind: 'task', value: t })}
              create={createTask}
            />
          )}
          {page === 'projects' && (
            <Projects
              tasks={tasks}
              create={createTask}
              select={(s) => {
                go('tasks')
                setProject(s)
              }}
            />
          )}
          {settingsVisited && (
            <div className="settings-container" hidden={page !== 'settings'}>
            <section className="panel sync-status-panel" aria-label="保存与同步状态">
              <h2>保存与同步</h2>
              <dl>
                <div><dt>工作台保存</dt><dd>{committed ? '已保存，等待读回' : data.revision !== undefined ? '已读取保存结果' : '以服务端响应为准'}</dd></div>
                <div><dt>网页读取</dt><dd>{error ? '连接待恢复 · ' : ''}{readLabel}</dd></div>
                <div><dt>Mac 摘要</dt><dd>{syncStatus ? exportLabels[syncStatus.export.state] : '摘要状态未知'}{syncStatus?.export.exportedAt ? ' · ' + timeOf(syncStatus.export.exportedAt, zone) : ''}</dd></div>
                <div><dt>手机读取</dt><dd>状态未知，需在手机核对</dd></div>
                <div><dt>主屏显示</dt><dd>状态未知，由系统安排刷新</dd></div>
              </dl>
              {syncStatus?.export.enabled === null && <p>使用其他 Mac 同步时，请在那台 Mac 或 iPhone 核对导出状态。</p>}
              <button className="btn" disabled={reading} onClick={() => void reload().catch(() => {})}>重新读取状态</button>
              <details><summary>查看工作台版本</summary><p>网页版本：{data.revision ?? '旧版服务未提供'}；摘要版本：{syncStatus?.export.exportedRevision ?? '未知'}。</p>{syncStatus?.export.lastError && <p>最近导出未完成，请检查 Mac 的摘要导出连接。</p>}</details>
            </section>
            <SettingsScreen
              aiConfig={aiConfig}
              checkAIConfig={checkAIConfig}
              settings={settings}
              saved={reload}
              logout={() =>
                void api('logout', 'POST', {})
                  .then(() =>
                    window.dispatchEvent(new Event('session-expired')),
                  )
                  .catch((e) => setFlash(errorText(e)))
              }
            />
            </div>
          )}
        </main>
      </div>
      {editor && (
        <EditForm
          key={formId}
          editor={editor}
          suspended={auth !== 'yes'}
          tasks={tasks}
          zone={zone}
          close={() => setEditor(null)}
          refresh={reload}
          saved={async () => {
            await reload()
            setQuick('')
            setFlash('工作台已更新')
          }}
          schedule={(t) => createEvent(day, undefined, t)}
        />
      )}
      {search && (
        <Dialog title="搜索工作台" close={() => setSearch(false)}>
          <div className="search-field">
            <Search size={18} />
            <input
              autoFocus
              placeholder="搜索任务或日程名称…"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
          </div>
          <div className="search-results">
            {results.length ? (
              results.map((x) => (
                <button key={x.label + x.id} onClick={() => open(x.editor)}>
                  <span>{x.title}</span>
                  <small>{x.label}</small>
                  <ArrowRight size={13} />
                </button>
              ))
            ) : (
              <p>没有匹配的任务或日程</p>
            )}
          </div>
        </Dialog>
      )}
      {flash && (
        <div className="toast" role="status">
          <span>{flash}</span>
          <button
            className="icon-btn"
            aria-label="关闭提示"
            onClick={() => setFlash('')}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
