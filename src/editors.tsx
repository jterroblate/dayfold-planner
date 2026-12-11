import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
} from 'react'
import {
  X,
  Trash2,
  Check,
  SquareCheck,
  CalendarDays,
  ArrowRight,
  Info,
} from 'lucide-react'
import {
  api,
  ApiError,
  errorText,
  wallDate,
  toISO,
  timeOf,
  shortDay,
  dayOf,
  statusNames,
  priorityNames,
  durationLabel,
  type Editor,
  type Task,
  type CalendarEvent,
  type Priority,
  type Status,
} from './model'

export function Dialog({
  title,
  close,
  children,
  wide = false,
  suspended = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  suspended?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    if (!suspended && !node.open) node.showModal()
    if (suspended && node.open) node.close()
    return () => node.close()
  }, [suspended])
  return (
    <dialog
      className={'dialog ' + (wide ? 'wide' : '')}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const box = ref.current.getBoundingClientRect()
          if (
            e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom
          )
            close()
        }
      }}
      aria-label={title}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          onClick={close}
        >
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
const toWall = (iso: string | null | undefined, zone: string) =>
  iso ? wallDate(iso, zone) : ''
export default function EditForm({
  editor,
  tasks,
  zone,
  close,
  saved,
  refresh,
  schedule,
  suspended = false,
}: {
  editor: Editor
  tasks: Task[]
  zone: string
  close: () => void
  saved: () => Promise<void>
  refresh: () => Promise<void>
  schedule: (task: Partial<Task>) => void
  suspended?: boolean
}) {
  const t = editor.kind === 'task' ? editor.value : undefined
  const ev = editor.kind === 'event' ? editor.value : undefined
  const isTask = editor.kind === 'task',
    id = editor.value?.id
  const [title, setTitle] = useState(editor.value?.title || ''),
    [description, setDescription] = useState(editor.value?.description || '')
  const [start, setStart] = useState(toWall(editor.value?.startAt, zone)),
    [end, setEnd] = useState(toWall(t?.dueAt || ev?.endAt, zone))
  const [priority, setPriority] = useState<Priority>(t?.priority || 'medium'),
    [status, setStatus] = useState<Status>(t?.status || 'todo')
  const [project, setProject] = useState(t?.project || ''),
    [tags, setTags] = useState(t?.tags?.join('、') || '')
  const [progress, setProgress] = useState(t?.progress || 0),
    [estimate, setEstimate] = useState(t?.estimateMinutes?.toString() || '')
  const [taskId, setTaskId] = useState(
      ev?.taskId ||
        (editor.kind === 'event' && editor.linkNewTask ? 'new' : ''),
    ),
    [reminder, setReminder] = useState(
      (t?.reminderMinutes ?? ev?.reminderMinutes)?.toString() ?? '',
    )
  const [startReminder, setStartReminder] = useState(
    t?.startReminderMinutes?.toString() ?? '',
  )
  const [message, setMessage] = useState(''),
    [conflicts, setConflicts] = useState<CalendarEvent[]>([]),
    [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState(false)
  const path = (isTask ? 'tasks' : 'events') + (id ? '/' + id : '')
  type WriteRequest = { path: string; method: string; payload?: unknown; key: string; version?: number }
  const request = useRef<WriteRequest | null>(null)
  const [phase, setPhase] = useState<'editing' | 'unknown' | 'committed'>('editing')
  const [version, setVersion] = useState(editor.value?.version)
  const [versionConflict, setVersionConflict] = useState(false)
  const [latest, setLatest] = useState<Task | CalendarEvent | null>(null)
  const [leave, setLeave] = useState<'close' | 'schedule' | null>(null)
  const [cancelUnknown, setCancelUnknown] = useState(false)
  const snapshot = JSON.stringify([title, description, start, end, priority, status, project, tags, progress, estimate, taskId, reminder, startReminder])
  const initial = useRef(snapshot)
  const dirty = snapshot !== initial.current
  const [deleteKey] = useState(() => crypto.randomUUID())
  function requestLeave(action: 'close' | 'schedule' = 'close') {
    if (busy) return
    if (phase === 'unknown') { setCancelUnknown(true); return }
    if (phase === 'editing' && dirty) { setLeave(action); return }
    if (action === 'schedule') schedule(t!)
    else close()
  }
  useEffect(() => {
    if ((phase !== 'editing' || !dirty) && phase !== 'unknown') return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, phase])
  const finish = async () => {
    try {
      await saved()
      close()
    } catch {
      setMessage('已保存，网页更新待重试。请重新读取，无需再次保存。')
    }
  }
  function payloadFor(allow = false) {
    const preserveTime = (wall: string, original?: string | null) =>
      original && wall === toWall(original, zone) ? original : toISO(wall, zone)
    const base = {
      title: title.trim(), description,
      startAt: preserveTime(start, editor.value?.startAt),
      reminderMinutes: (isTask && !end) || reminder === '' ? null : Number(reminder),
    }
    if (!base.title) throw new Error('请填写名称。')
    const newLinkedTask = !isTask && !id && taskId === 'new'
    const eventEnd = isTask ? null : preserveTime(end, ev?.endAt)
    const eventFields = { ...base, endAt: eventEnd, ...(allow ? { allowConflict: true } : {}) }
    return {
      newLinkedTask,
      payload: isTask ? {
        ...base, dueAt: preserveTime(end, t?.dueAt),
        startReminderMinutes: start && startReminder !== '' ? Number(startReminder) : null,
        priority, status, project,
        tags: tags.split(/[、,，]/).map((s) => s.trim()).filter(Boolean),
        progress: status === 'completed' ? 100 : progress,
        estimateMinutes: estimate === '' ? null : Number(estimate),
      } : newLinkedTask ? {
        task: { title: base.title, description, startAt: base.startAt,
          estimateMinutes: base.startAt && eventEnd ? Math.round((Date.parse(eventEnd) - Date.parse(base.startAt)) / 60000) : null },
        event: eventFields,
      } : { ...eventFields, taskId: taskId || null },
    }
  }
  async function runWrite(current: WriteRequest) {
    request.current = current
    setBusy(true)
    setMessage('')
    setConflicts([])
    try {
      await api(current.path, current.method, current.payload, current.key, current.version)
      setPhase('committed')
      request.current = null
      setVersionConflict(false)
      setLatest(null)
      await finish()
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500 || (phase === 'unknown' && error.status === 401)) {
        setPhase('unknown')
        setMessage('保存结果待确认。' + errorText(error) + '请用原请求核实，当前内容已暂时锁定。')
      } else {
        // A complete rejection confirms no change committed. The next attempt is a new request.
        request.current = null
        setPhase('editing')
        setMessage(error.status === 412
          ? '此记录已由另一入口更新。你的草稿已保留，请读取最新记录并比较。'
          : errorText(error))
        if (error.status === 412) { setVersionConflict(true); setLatest(null); void refresh().catch(() => {}) }
        if (error.status === 409 && Array.isArray(error.details)) setConflicts(error.details)
      }
    } finally { setBusy(false) }
  }
  async function save(allow = false) {
    if (busy || phase === 'committed' || versionConflict) return
    if (phase === 'unknown') { if (request.current) await runWrite(request.current); return }
    try {
      const { payload, newLinkedTask } = payloadFor(allow)
      await runWrite({ path: newLinkedTask ? 'events/with-task' : path,
        method: id ? 'PATCH' : 'POST', payload, key: crypto.randomUUID(), version })
    } catch (error) { setMessage(errorText(error)) }
  }
  async function readLatest() {
    setBusy(true)
    try { setLatest(await api<Task | CalendarEvent>(path)) }
    catch (error) { setMessage('草稿仍在。' + errorText(error)) }
    finally { setBusy(false) }
  }
  async function remove() {
    if (busy || phase !== 'editing' || versionConflict) return
    await runWrite({ path, method: 'DELETE', key: deleteKey, version })
  }
  let differences: { name: string; mine: string; theirs: string }[] = []
  if (latest) {
    try {
      const mine = payloadFor().payload as Record<string, unknown>
      const names: Record<string, string> = { title: '名称', description: '备注', startAt: '开始时间', dueAt: '截止时间', endAt: '结束时间', priority: '优先级', status: '状态', project: '所属项目', tags: '标签', progress: '完成进度', estimateMinutes: '预计工时', taskId: '关联任务', reminderMinutes: '提醒', startReminderMinutes: '计划开始提醒' }
      const text = (key: string, value: unknown) => {
        if (value === null || value === undefined || value === '') return '未设置'
        if (key.endsWith('At') && typeof value === 'string') return wallDate(value, zone).replace('T', ' ')
        if (key === 'status') return statusNames[value as Status]
        if (key === 'priority') return priorityNames[value as Priority]
        if (key === 'taskId') return tasks.find((task) => task.id === value)?.title || String(value)
        return Array.isArray(value) ? value.join('、') || '未设置' : String(value)
      }
      differences = Object.entries(mine).filter(([key, value]) => key in names && JSON.stringify(value) !== JSON.stringify((latest as unknown as Record<string, unknown>)[key]))
        .map(([key, value]) => ({ name: names[key], mine: text(key, value), theirs: text(key, (latest as unknown as Record<string, unknown>)[key]) }))
    } catch { /* Keep the draft editable if a local date is incomplete. */ }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save()
  }
  const listId = 'project-suggestions'
  let period: { total: string; elapsed: string; remaining: string } | undefined
  if (isTask && end) {
    try {
      const instant = (wall: string, original?: string | null) =>
        original && wall === toWall(original, zone)
          ? Date.parse(original)
          : Date.parse(toISO(wall, zone)!)
      const now = Date.now()
      const origin = start
        ? instant(start, t?.startAt)
        : Date.parse(t?.createdAt || new Date(now).toISOString())
      const due = instant(end, t?.dueAt)
      if (due > origin)
        period = {
          total: durationLabel(due - origin),
          elapsed: durationLabel(Math.max(0, now - origin)),
          remaining:
            Math.min(
              100,
              Math.max(0, Math.round(((due - now) * 100) / (due - origin))),
            ) + '%',
        }
    } catch {
      /* The form validates incomplete or nonexistent local dates on save. */
    }
  }
  return (
    <Dialog
      close={() => requestLeave()}
      suspended={suspended}
      title={(id ? '编辑' : '新建') + (isTask ? '任务' : '日程')}
    >
      <form
        onSubmit={submit}
        onChange={() => {
          setConflicts([])
          setDeleting(false)
        }}
      >
        <div className="form-body">
          {editor.note && (
            <div className="notice">
              <Info size={15} />
              {editor.note}
            </div>
          )}
          <fieldset className="editor-fields" disabled={busy || phase !== 'editing'}>
          <label className="field">
            名称
            <input
              autoFocus
              required
              maxLength={200}
              placeholder={isTask ? '要完成什么？' : '安排什么活动？'}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="field-pair">
            <label className="field">
              {isTask ? '计划开始' : '开始时间'}
              <input
                type="datetime-local"
                required={!isTask}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label className="field">
              {isTask ? '截止时间' : '结束时间'}
              <input
                type="datetime-local"
                required={!isTask}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
          </div>
          {period && (
            <dl className="period-details">
              <div>
                <dt>计划总时长</dt>
                <dd>{period.total}</dd>
              </div>
              <div>
                <dt>自计划开始已过</dt>
                <dd>{period.elapsed}</dd>
              </div>
              <div>
                <dt>时间剩余</dt>
                <dd>{period.remaining}</dd>
              </div>
            </dl>
          )}
          {isTask ? (
            <>
              <div className="field-pair">
                <label className="field">
                  优先级
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as Priority)}
                  >
                    {Object.entries(priorityNames).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  状态
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as Status)}
                  >
                    {Object.entries(statusNames).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="field-pair">
                <label className="field">
                  所属项目
                  <input
                    list={listId}
                    placeholder="可选"
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                  />
                  <datalist id={listId}>
                    {[
                      ...new Set(tasks.map((t) => t.project).filter(Boolean)),
                    ].map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </datalist>
                </label>
                <label className="field">
                  预计工时（分钟）
                  <input
                    type="number"
                    min="1"
                    placeholder="可选"
                    value={estimate}
                    onChange={(e) => setEstimate(e.target.value)}
                  />
                </label>
              </div>
              <label className="field">
                完成进度 · {status === 'completed' ? 100 : progress}%
                <input
                  type="range"
                  min="0"
                  max="100"
                  disabled={status === 'completed'}
                  value={status === 'completed' ? 100 : progress}
                  onChange={(e) => setProgress(Number(e.target.value))}
                />
              </label>
              <label className="field">
                标签
                <input
                  placeholder="多个标签用顿号分隔"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                />
              </label>
            </>
          ) : (
            <label className="field">
              关联任务
              <select
                value={taskId}
                onChange={(e) => setTaskId(e.target.value)}
              >
                <option value="">独立日程</option>
                {!id && <option value="new">新建同名任务并关联</option>}
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isTask && (
            <label className="field">
              计划开始提醒
              <select
                disabled={!start}
                value={start ? startReminder : ''}
                onChange={(e) => setStartReminder(e.target.value)}
              >
                <option value="">
                  {start ? '关闭提醒' : '请先填写计划开始时间'}
                </option>
                {[
                  ...new Set([
                    0,
                    10,
                    30,
                    60,
                    1440,
                    ...(startReminder === '' ? [] : [Number(startReminder)]),
                  ]),
                ].map((n) => (
                  <option key={n} value={n}>
                    {n === 0
                      ? '开始时'
                      : '开始前 ' +
                        (n >= 1440 ? n / 1440 + ' 天' : n + ' 分钟')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            {isTask ? '截止提醒' : '日程开始提醒'}
            <select
              value={isTask && !end ? '' : reminder}
              disabled={isTask && !end}
              onChange={(e) => setReminder(e.target.value)}
            >
              <option value="">关闭提醒</option>
              {(isTask ? [0, 60, 1440, 4320, -1440] : [0, 10, 30, 60, 1440])
                .concat(reminder !== '' ? [Number(reminder)] : [])
                .filter((v, i, a) => i === a.indexOf(v))
                .map((v) => (
                  <option value={v} key={v}>
                    {v === 0
                      ? isTask
                        ? '截止时'
                        : '开始时'
                      : v < 0
                        ? '逾期 ' + Math.abs(v) / 60 + ' 小时'
                        : (isTask ? '截止前 ' : '开始前 ') +
                          (v >= 1440 ? v / 1440 + ' 天' : v + ' 分钟')}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            备注
            <textarea
              rows={2}
              placeholder="补充细节…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          {isTask && id && (
            <button
              className="text-btn"
              type="button"
              onClick={() => requestLeave('schedule')}
            >
              <CalendarDays size={16} />
              为此任务安排时段
              <ArrowRight size={14} />
            </button>
          )}
          </fieldset>
          {message && (
            <p className={phase === 'committed' ? 'notice' : 'error'} role={phase === 'committed' ? 'status' : 'alert'}>
              {message}
            </p>
          )}
          {phase === 'committed' && <button type="button" className="btn" disabled={busy} onClick={() => { setBusy(true); void finish().finally(() => setBusy(false)) }}>重新读取</button>}
          {phase === 'unknown' && <div className="recovery-actions"><button type="button" className="primary" disabled={busy} onClick={() => void save()}>核实并重试保存</button><button type="button" className="btn" disabled={busy} onClick={() => setCancelUnknown(true)}>取消核实</button></div>}
          {cancelUnknown && <div className="draft-guard" role="alert"><p>取消核实不会撤销可能已经保存的内容。继续编辑前，请先核对工作台，避免重复新增。</p><button type="button" className="btn" onClick={() => setCancelUnknown(false)}>继续核实</button><button type="button" className="danger-btn" onClick={() => { request.current = null; setPhase('editing'); setCancelUnknown(false); setMessage('已取消核实，草稿保留。再次保存前请先核对是否已经写入。') }}>仍要取消核实</button></div>}
          {versionConflict && <div className="version-conflict"><button type="button" className="btn" disabled={busy} onClick={() => void readLatest()}>读取最新记录并比较</button>{latest && <><p>保存草稿会替换下列最新字段，请先核对。其他入口后续若再修改，仍需重新比较。</p>{differences.length ? <table><thead><tr><th>字段</th><th>我的草稿</th><th>最新记录</th></tr></thead><tbody>{differences.map((difference) => <tr key={difference.name}><th>{difference.name}</th><td>{difference.mine}</td><td>{difference.theirs}</td></tr>)}</tbody></table> : <p>草稿与最新记录的可编辑内容相同。</p>}<button type="button" className="btn" disabled={busy || latest.version === undefined} onClick={() => { setVersion(latest.version); setVersionConflict(false); request.current = null; setMessage('已核对最新记录。草稿保留，请再次点击保存。'); setLatest(null) }}>已核对，以最新版本保存我的草稿</button></>}</div>}
          {leave && <div className="draft-guard" role="alert"><p>有尚未保存的修改，要放弃这些修改吗？</p><button type="button" className="btn" onClick={() => setLeave(null)}>继续编辑</button><button type="button" className="danger-btn" onClick={() => { if (leave === 'schedule') schedule(t!); else close() }}>放弃修改</button></div>}
          {conflicts.length > 0 && (
            <div className="notice conflict">
              <div>
                {conflicts.map((c) => (
                  <div key={c.id}>
                    {shortDay(dayOf(c.startAt, zone))} {timeOf(c.startAt, zone)}
                    –{timeOf(c.endAt, zone)}　{c.title}
                  </div>
                ))}
              </div>
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void save(true)}
              >
                确认重叠并保存
              </button>
            </div>
          )}
          {deleting && (
            <div className="notice conflict">
              删除「{editor.value?.title}」？
              <button
                type="button"
                className="danger-btn"
                onClick={() => void remove()}
                disabled={busy}
              >
                确认删除
              </button>
            </div>
          )}
        </div>
        <footer className="dialog-actions">
          {id && (
            <button
              type="button"
              className="icon-btn danger"
              aria-label="删除"
              onClick={() => setDeleting(true)}
              disabled={busy || phase !== 'editing' || versionConflict}
            >
              <Trash2 size={17} />
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => requestLeave()} disabled={busy}>
            {phase === 'committed' ? '关闭' : '取消'}
          </button>
          <button className="primary" disabled={busy || phase !== 'editing' || versionConflict}>
            {id ? (
              <Check size={16} />
            ) : isTask ? (
              <SquareCheck size={16} />
            ) : (
              <CalendarDays size={16} />
            )}{' '}
            {busy
              ? '处理中…'
              : taskId === 'new'
                ? '保存任务与日程'
                : '保存' + (isTask ? '任务' : '日程')}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
