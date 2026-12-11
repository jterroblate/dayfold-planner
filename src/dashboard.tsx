import { useState, type ReactNode } from 'react'
import { labels } from './status-labels'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarDays,
  Check,
  Inbox,
  ListTodo,
  Plus,
  SlidersHorizontal,
  Tag,
} from 'lucide-react'
import {
  active,
  api,
  dayOf,
  deadlineInfo,
  priorityNames,
  shortDay,
  statusNames,
  timeOf,
  type Task,
} from './model'
export function Empty({
  icon,
  children,
  action,
  onAction,
}: {
  icon: ReactNode
  children: ReactNode
  action?: string
  onAction?: () => void
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <div>{children}</div>
      {action && (
        <button className="text-btn" onClick={onAction}>
          {action}
          <ArrowRight size={14} />
        </button>
      )}
    </div>
  )
}
export function PanelTitle({
  icon,
  title,
  count,
  action,
}: {
  icon: ReactNode
  title: string
  count?: number
  action?: ReactNode
}) {
  return (
    <div className="panel-title">
      <span className="panel-icon">{icon}</span>
      <h2>{title}</h2>
      {count !== undefined && <span className="count">{count}</span>}
      <div className="spacer" />
      {action}
    </div>
  )
}
export function TaskRow({
  t,
  zone,
  toggle,
  edit,
  drag,
  onDrop,
  move,
}: {
  t: Task
  zone: string
  toggle: (t: Task) => void
  edit: (t: Task) => void
  drag?: (id: string) => void
  onDrop?: (id: string) => void
  move?: (n: number) => void
}) {
  return (
    <div
      className={'task-row ' + (!active(t) ? 'inactive' : '')}
      draggable={!!drag}
      onDragStart={() => drag?.(t.id)}
      onDragOver={(e) => {
        if (drag) e.preventDefault()
      }}
      onDrop={() => onDrop?.(t.id)}
    >
      <button
        className={'task-check ' + (t.status === 'completed' ? 'checked' : '')}
        aria-label={
          (t.status === 'completed' ? '重新打开' : '完成') +
          '「' +
          t.title +
          '」'
        }
        onClick={() => toggle(t)}
      >
        {t.status === 'completed' ? <Check size={13} /> : null}
      </button>
      <button className="task-info" onClick={() => edit(t)}>
        <b>{t.title}</b>
        <small>
          {t.project && (
            <span>
              <Tag size={11} />
              {t.project}
            </span>
          )}
          {t.dueAt && (
            <span>
              <CalendarDays size={11} />
              {shortDay(dayOf(t.dueAt, zone))}截止
            </span>
          )}
          {!t.project && !t.dueAt && statusNames[t.status]}
          {t.tags.length > 0 && (
            <span>{t.tags.map((s) => '#' + s).join(' ')}</span>
          )}
        </small>
      </button>
      {t.priority !== 'medium' && (
        <span className={'priority ' + t.priority}>
          {priorityNames[t.priority]}
        </span>
      )}
      {move && (
        <div className="move-buttons">
          <button
            className="icon-btn"
            aria-label="上移"
            onClick={() => move(-1)}
          >
            <ArrowUp size={13} />
          </button>
          <button
            className="icon-btn"
            aria-label="下移"
            onClick={() => move(1)}
          >
            <ArrowDown size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
export function DeadlineCard({
  t,
  zone,
  days,
  now,
  edit,
}: {
  t: Task
  zone: string
  days: number
  now: number
  edit: (t: Task) => void
}) {
  const { ratio, countdown, tone, state } = deadlineInfo(t, now, days)
  return (
    <button className={'deadline-card ' + tone} onClick={() => edit(t)}>
      <div className="deadline-meta">
        <span>
          <span className="dot" /> {labels.deadline[state]}
        </span>
        {countdown && <span className="deadline-countdown">{countdown}</span>}
      </div>
      <b>{t.title}</b>
      <small>
        {shortDay(dayOf(t.dueAt!, zone))} {timeOf(t.dueAt!, zone)} 截止
      </small>
      <div className="bar">
        <i style={{ width: ratio + '%' }} />
      </div>
      <div className="progress-caption">
        <span>时间剩余 {ratio}%</span>
        <span>任务完成 {t.progress}%</span>
      </div>
    </button>
  )
}
export function TasksScreen({
  tasks,
  zone,
  edit,
  toggle,
  create,
  inbox,
  refresh,
  fail,
  project,
  onProject,
  allTasks,
}: {
  tasks: Task[]
  zone: string
  edit: (t: Task) => void
  toggle: (t: Task) => void
  create: () => void
  inbox: boolean
  refresh: () => Promise<void>
  fail: (s: string) => void
  project: string
  onProject: (s: string) => void
  allTasks: Task[]
}) {
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('all'),
    [order, setOrder] = useState('manual'),
    [dragged, setDragged] = useState('')
  const filtered = tasks.filter(
    (t) =>
      (!project || project === t.project) &&
      (filter === 'all' ||
        (filter === 'active' ? active(t) : filter === t.status)) &&
      [t.title, t.description, t.project, ...t.tags]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
  const sorted = [...filtered].sort((a, b) =>
    order === 'due'
      ? (a.dueAt || 'z').localeCompare(b.dueAt || 'z')
      : order === 'priority'
        ? ['high', 'medium', 'low'].indexOf(a.priority) -
          ['high', 'medium', 'low'].indexOf(b.priority)
        : order === 'newest'
          ? b.createdAt.localeCompare(a.createdAt)
          : (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
            a.createdAt.localeCompare(b.createdAt),
  )
  async function reorder(from: string, to: string) {
    if (!from || from === to) return
    const all = [...allTasks].sort(
      (a, b) =>
        (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
        a.createdAt.localeCompare(b.createdAt),
    )
    const moving = all.find((t) => t.id === from)
    if (!moving) return
    const newOrder = all.filter((t) => t.id !== from)
    newOrder.splice(
      all.findIndex((t) => t.id === to),
      0,
      moving,
    )
    try {
      await api('tasks/reorder', 'POST', { ids: newOrder.map((t) => t.id) })
      await refresh()
    } catch (e) {
      fail(e instanceof Error ? e.message : '排序失败')
    }
  }
  return (
    <div className="panel">
      <div className="filters">
        <input
          type="search"
          aria-label="搜索任务"
          placeholder="搜索任务、项目或标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="select-wrap">
          <SlidersHorizontal size={14} />
          <select
            aria-label="排序"
            value={order}
            onChange={(e) => setOrder(e.target.value)}
          >
            <option value="manual">手动排序</option>
            <option value="due">截止时间</option>
            <option value="priority">优先级</option>
            <option value="newest">最近创建</option>
          </select>
        </label>
      </div>
      <div className="filter-tabs">
        {[
          ['all', '全部'],
          ['active', '未完成'],
          ['in_progress', '进行中'],
          ['completed', '已完成'],
          ['cancelled', '已取消'],
        ].map(([k, v]) => (
          <button
            key={k}
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
          >
            {v}
          </button>
        ))}
        {project && (
          <button onClick={() => onProject('')}>项目 · {project} ×</button>
        )}
      </div>
      {sorted.length ? (
        <div className="task-list">
          {sorted.map((t, i) => (
            <TaskRow
              key={t.id}
              t={t}
              zone={zone}
              edit={edit}
              toggle={toggle}
              drag={order === 'manual' ? setDragged : undefined}
              onDrop={(id) => void reorder(dragged, id)}
              move={
                order === 'manual'
                  ? (n) => {
                      if (sorted[i + n]) void reorder(t.id, sorted[i + n].id)
                    }
                  : undefined
              }
            />
          ))}
        </div>
      ) : (
        <Empty icon={<Inbox />} action="添加任务" onAction={create}>
          {query || filter !== 'all'
            ? '没有符合条件的任务'
            : inbox
              ? '收集箱已清空'
              : '还没有任务'}
        </Empty>
      )}
    </div>
  )
}
