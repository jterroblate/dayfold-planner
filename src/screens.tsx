import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  Clock3,
  Flag,
  Folder,
  History,
  Monitor,
  Settings as Cog,
  Shield,
  SunMoon,
  Timer,
  LogOut,
  KeyRound,
} from 'lucide-react'
import {
  api,
  ApiError,
  active,
  errorText,
  wallDate,
  type Settings,
  type Task,
} from './model'
import { DeadlineCard, Empty, PanelTitle } from './dashboard'
import { labels, type AIConfigState } from './status-labels'
export function Deadlines({
  tasks,
  settings,
  now,
  edit,
  create,
}: {
  tasks: Task[]
  settings: Settings
  now: number
  edit: (t: Task) => void
  create: () => void
}) {
  const [all, setAll] = useState(false),
    [compact, setCompact] = useState(false)
  const list = tasks
    .filter((t) => t.dueAt && (all || active(t)))
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))
  return (
    <div className="panel">
      <PanelTitle
        title="截止看板"
        icon={<Timer size={17} />}
        count={list.length}
        action={
          <div className="switcher">
            <button aria-pressed={!compact} onClick={() => setCompact(false)}>
              卡片
            </button>
            <button aria-pressed={compact} onClick={() => setCompact(true)}>
              列表
            </button>
          </div>
        }
      />
      <div className="table-tools">
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setAll(e.target.checked)}
          />{' '}
          包含已完成与已取消
        </label>
        <span>按截止时间排序</span>
      </div>
      {list.length ? (
        <div className={'deadline-deck ' + (compact ? 'compact-list' : '')}>
          {list.map((t) => (
            <DeadlineCard
              key={t.id}
              t={t}
              days={settings.urgentDays}
              zone={settings.timezone}
              edit={edit}
              now={now}
            />
          ))}
        </div>
      ) : (
        <Empty icon={<Flag />} action="设置截止任务" onAction={create}>
          暂时没有截止任务
        </Empty>
      )}
    </div>
  )
}
export function Projects({
  tasks,
  select,
  create,
}: {
  tasks: Task[]
  select: (s: string) => void
  create: () => void
}) {
  const projects = [
    ...new Set(tasks.map((t) => t.project).filter(Boolean)),
  ].sort()
  return (
    <div className="panel">
      <PanelTitle
        title="我的项目"
        icon={<Folder size={18} />}
        count={projects.length}
      />
      {projects.length ? (
        <div className="project-grid">
          {projects.map((p) => {
            const ts = tasks.filter((t) => t.project === p)
            const done = ts.filter((t) => t.status === 'completed').length
            return (
              <button key={p} onClick={() => select(p)}>
                <Folder size={21} />
                <b>{p}</b>
                <span>
                  已完成 {done} / {ts.length} 项
                </span>
                <div className="bar">
                  <i style={{ width: (100 * done) / ts.length + '%' }} />
                </div>
                <ArrowRight className="end-arrow" size={15} />
              </button>
            )
          })}
        </div>
      ) : (
        <Empty icon={<Folder />} action="创建带项目的任务" onAction={create}>
          给任务填写所属项目后，即可在这里集中查看。
        </Empty>
      )}
    </div>
  )
}
type Log = {
  id: number
  createdAt: string
  actor: string
  action: string
  summary: string
  outcome: string
}
export function SettingsScreen({
  aiConfig,
  checkAIConfig,
  settings,
  saved,
  logout,
}: {
  settings: Settings
  saved: () => Promise<void>
  logout: () => void
  aiConfig: AIConfigState
  checkAIConfig: () => Promise<void>
}) {
  const [theme, setTheme] = useState(settings.theme),
    [zone, setZone] = useState(settings.timezone),
    [urgent, setUrgent] = useState(settings.urgentDays)
  const [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false),
    [logs, setLogs] = useState<Log[]>([]),
    [logError, setLogError] = useState(''),
    [page, setPage] = useState(1)
  function loadLogs() {
    void api<Log[]>('logs')
      .then((v) => {
        setLogs(v)
        setLogError('')
      })
      .catch((e) => setLogError(errorText(e)))
  }
  useEffect(loadLogs, [])
  const [savePhase, setSavePhase] = useState<'editing' | 'unknown' | 'committed'>('editing')
  const pending = useRef<{ body: object; key: string } | null>(null)
  const initialPreferences = useRef(JSON.stringify({ theme, timezone: zone, urgentDays: urgent }))
  const preferencesDirty = JSON.stringify({ theme, timezone: zone, urgentDays: urgent }) !== initialPreferences.current
  useEffect(() => {
    if (busy || savePhase !== 'editing' || preferencesDirty) return
    initialPreferences.current = JSON.stringify({ theme: settings.theme, timezone: settings.timezone, urgentDays: settings.urgentDays })
    setTheme(settings.theme); setZone(settings.timezone); setUrgent(settings.urgentDays)
  }, [settings.theme, settings.timezone, settings.urgentDays, busy, savePhase, preferencesDirty])
  useEffect(() => {
    if (savePhase !== 'unknown' && !(savePhase === 'editing' && preferencesDirty)) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [savePhase, preferencesDirty])
  async function readSaved() {
    try { await saved(); initialPreferences.current = JSON.stringify({ theme, timezone: zone, urgentDays: urgent }); setSavePhase('editing'); setMsg('设置已保存，网页已更新'); loadLogs() }
    catch { setMsg('已保存，网页更新待重试。请重新读取。') }
  }
  async function save() {
    if (busy) return
    setBusy(true)
    setMsg('')
    if (savePhase === 'committed') { await readSaved(); setBusy(false); return }
    const current = pending.current || { body: { theme, timezone: zone, urgentDays: urgent }, key: crypto.randomUUID() }
    pending.current = current
    try {
      await api('settings', 'PATCH', current.body, current.key)
      pending.current = null
      setSavePhase('committed')
      await readSaved()
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || (savePhase === 'unknown' && e.status === 401)) {
        setSavePhase('unknown')
        setMsg('保存结果待确认。请核实并重试原设置。' + errorText(e))
      } else { pending.current = null; setSavePhase('editing'); setMsg(errorText(e)) }
    } finally { setBusy(false) }
  }
  return (
    <div className="settings-layout">
      <div className="panel">
        <PanelTitle title="偏好设置" icon={<Cog size={17} />} />
        <form
          className="prefs"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <label>
            <span>
              <SunMoon />
              外观
            </span>
            <select
              disabled={busy || savePhase !== 'editing'}
              value={theme}
              onChange={(e) => setTheme(e.target.value as Settings['theme'])}
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </label>
          <label>
            <span>
              <Clock3 />
              显示时区
            </span>
            <input
              list="timezones"
              disabled={busy || savePhase !== 'editing'}
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              required
            />
            <datalist id="timezones">
              {[
                ...new Set([
                  Intl.DateTimeFormat().resolvedOptions().timeZone,
                  'Asia/Shanghai',
                  'Asia/Tokyo',
                  'Asia/Singapore',
                  'Europe/London',
                  'America/New_York',
                  'America/Los_Angeles',
                  'UTC',
                ]),
              ].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </datalist>
          </label>
          <label>
            <span>
              <Flag />
              临近截止天数
            </span>
            <input
              required
              type="number"
              min="0"
              max="365"
              disabled={busy || savePhase !== 'editing'}
              value={urgent}
              onChange={(e) => setUrgent(Number(e.target.value))}
            />
          </label>
          <div className="button-row">
            <span role="status">{msg}</span>
            <span className="spacer" />
            <button className="primary" disabled={busy}>
              <Check size={14} />
              {savePhase === 'committed' ? '重新读取' : savePhase === 'unknown' ? '核实并重试保存' : '保存设置'}
            </button>
          </div>
        </form>
      </div>
      <div className="panel">
        <PanelTitle title="连接与账户" icon={<Shield size={16} />} />
        <div className="connection">
          <div>
            <Monitor size={17} />
            <b>Agent 接入地址</b>
          </div>
          <code>{location.origin}/mcp</code>
          <p>
            在 Mac 菜单栏的时序菜单中选择「复制 Agent
            密钥」。从源码运行时，可在项目目录获取密钥。
          </p>
          <code>node server/credentials.mjs token</code>
          <section className="ai-config">
            <div>
              <b>AI 快捷录入</b>
              <span role="status">{labels.ai[aiConfig]}</span>
            </div>
            {aiConfig === 'unconfigured' && (
              <p>
                当前使用本地规则解析时间。在服务端配置 PLANNER_AI_URL 和
                PLANNER_AI_MODEL 并重启后，即可在快捷录入中选择 AI 解析。
              </p>
            )}
            {aiConfig === 'configured' && (
              <p>使用快捷录入旁的「AI 解析」生成可编辑草稿。</p>
            )}
            <button
              className="text-btn"
              disabled={aiConfig === 'checking'}
              onClick={() => void checkAIConfig()}
            >
              重新检查配置
            </button>
          </section>
          <button className="btn" onClick={logout}>
            <LogOut size={15} />
            退出登录
          </button>
        </div>
      </div>
      <div className="panel logs">
        <PanelTitle
          title="操作记录"
          icon={<History size={17} />}
          action={
            <button className="text-btn" onClick={loadLogs}>
              刷新
            </button>
          }
        />
        {logError ? (
          <p className="error">{logError}</p>
        ) : logs.length ? (
          <>
            <div className="log-list">
              {logs.slice(0, page * 15).map((l) => (
                <div key={l.id}>
                  <b>{l.summary || l.action}</b>
                  <small>
                    {wallDate(l.createdAt, settings.timezone).replace('T', ' ')}{' '}
                    · {l.actor} · {l.outcome === 'success' ? '成功' : '失败'}
                  </small>
                </div>
              ))}
            </div>
            {logs.length > page * 15 && (
              <button
                className="btn more-logs"
                onClick={() => setPage(page + 1)}
              >
                更多记录
              </button>
            )}
          </>
        ) : (
          <Empty icon={<History />}>暂无操作记录</Empty>
        )}
      </div>
    </div>
  )
}
export function Login({ done }: { done: () => Promise<void> }) {
  const [password, setPassword] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function enter() {
    setBusy(true)
    try {
      await api('login', 'POST', { password })
      await done()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <img src="/mark.svg" alt="" />
          <span>
            时序 <small>DAYBOOK</small>
          </span>
        </div>
        <div className="login-art" aria-hidden="true">
          <div />
          <i />
          <span />
        </div>
        <div className="login-form">
          <h1>打开个人工作台</h1>
          <p>输入本机工作台密码，访问你的任务和日历。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void enter()
            }}
          >
            <label className="field">
              工作台密码
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete="current-password"
                required
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              <KeyRound size={16} />
              {busy ? '正在打开…' : '进入工作台'}
              <ArrowRight size={15} />
            </button>
          </form>
          <details>
            <summary>如何获取登录密码？</summary>Mac
            应用版请点击菜单栏日历图标，选择「打开个人日程」即可登录。
            <br />
            源码版在项目目录运行{' '}
            <code>node server/credentials.mjs password</code>，或运行{' '}
            <code>node server/open.mjs</code> 直接打开。
          </details>
        </div>
      </div>
    </main>
  )
}
