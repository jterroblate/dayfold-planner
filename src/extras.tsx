import { useEffect, useRef, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { Temporal } from '@js-temporal/polyfill'
import './extras.css'
import { api, ApiError } from './model'

type TaskChoice = {
  id: string
  title: string
  status: string
  dueAt?: string | null
  estimateMinutes?: number | null
}
type Proposed = {
  title: string
  taskId: string
  startAt: string
  endAt: string
}
type Preview = {
  previewToken: string
  previewExpiresAt: string
  events: Proposed[]
  requestedMinutes: number
  remainingMinutes: number
  timezone: string
}

async function request(url: string, payload: object, key?: string) {
  return api<Preview>('schedule/' + url, 'POST', payload, key)
}

export function SchedulePlanner({
  tasks,
  onSaved,
  timezone,
  suspended = false,
}: {
  tasks: TaskChoice[]
  events?: unknown[]
  onSaved: () => unknown
  timezone?: string
  suspended?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const zone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const available = tasks.filter(
    (t) => !['completed', 'cancelled'].includes(t.status),
  )
  const [taskId, setTask] = useState('')
  const [minutes, setMinutes] = useState('')
  const [until, setUntil] = useState('')
  const [block, setBlock] = useState('60')
  const [weekdaysOnly, setWeekdaysOnly] = useState(false)
  const [spreadAcrossDays, setSpreadAcrossDays] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState('')
  const [open, setOpen] = useState(false)
  const [applyUnknown, setApplyUnknown] = useState(false)
  const [committed, setCommitted] = useState(false)
  useEffect(() => {
    if (open && !suspended && !dialog.current?.open) dialog.current?.showModal()
    if (suspended && dialog.current?.open) dialog.current.close()
  }, [open, suspended])
  function choose(id: string) {
    const task = available.find((t) => t.id === id)
    setTask(id)
    setMinutes('')
    setPreview(null)
    setError('')
    const last = task?.dueAt
      ? Temporal.Instant.from(task.dueAt).toZonedDateTimeISO(zone).toPlainDate()
      : Temporal.Now.plainDateISO(zone).add({ days: 7 })
    setUntil(last.toString())
  }
  function close() {
    if (!busy && !applyUnknown) {
      dialog.current?.close()
      setOpen(false)
    }
  }
  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (preview) {
        if (!committed) {
          await request('apply', { events: preview.events, confirmed: true, previewToken: preview.previewToken }, key)
          setApplyUnknown(false)
          setCommitted(true)
        }
        try {
          await onSaved()
          dialog.current?.close()
          setOpen(false)
          setCommitted(false)
        } catch {
          setError('已保存，网页更新待重试。请重新读取，无需再次写入。')
        }
      } else {
        const end = Temporal.PlainDate.from(until)
          .add({ days: 1 })
          .toZonedDateTime(zone)
          .toInstant()
          .toString()
        const result = await request('preview', {
          taskId,
          from: new Date().toISOString(),
          to: end,
          timezone: zone,
          blockMinutes: Number(block),
          weekdaysOnly,
          spreadAcrossDays,
          ...(minutes ? { minutes: Number(minutes) } : {}),
        })
        setPreview(result)
        setKey(crypto.randomUUID())
      }
    } catch (e) {
      if (preview && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || (applyUnknown && e.status === 401))) {
        setApplyUnknown(true)
        setError('保存结果待确认，请核实并重试原安排。' + (e instanceof Error ? e.message : ''))
      } else {
        setApplyUnknown(false)
        if (e instanceof ApiError && ['STALE_PREVIEW', 'STALE_PLAN', 'TIME_CONFLICT'].includes(e.code)) {
          setPreview(null)
          setKey('')
          setError('任务或日历已变化，请重新预览可用时间。')
        } else setError(e instanceof Error ? e.message : '操作失败')
      }
    } finally {
      setBusy(false)
    }
  }
  const format = (iso: string) =>
    new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: zone,
    }).format(new Date(iso))
  return (
    <>
      <button
        type="button"
        className="plan-trigger"
        onClick={() => {
          if (!applyUnknown && !committed) choose(available[0]?.id ?? '')
          setWeekdaysOnly(false)
          setSpreadAcrossDays(false)
          setOpen(true)
        }}
      >
        <CalendarClock size={15} />
        安排空档
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="plan-dialog"
          aria-labelledby="plan-heading"
          onCancel={(e) => {
            if (busy || applyUnknown) e.preventDefault()
            else setOpen(false)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <div className="plan-heading">
              <h2 id="plan-heading">安排任务时间</h2>
              <button aria-label="关闭排程" type="button" onClick={close}>
                <X size={19} />
              </button>
            </div>
            {available.length === 0 ? (
              <p>创建一个待办任务后，即可为它寻找空档。</p>
            ) : (
              <>
                <label>
                  任务
                  <select
                    aria-label="任务"
                    value={taskId}
                    disabled={busy || applyUnknown || committed}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {available.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="plan-fields">
                  <label>
                    安排至
                    <input
                      type="date"
                      required
                      disabled={busy || applyUnknown || committed}
                      value={until}
                      onChange={(e) => {
                        setUntil(e.target.value)
                        setPreview(null)
                      }}
                    />
                  </label>
                  <label>
                    每段时长
                    <select
                      value={block}
                      disabled={busy || applyUnknown || committed}
                      onChange={(e) => {
                        setBlock(e.target.value)
                        setPreview(null)
                      }}
                    >
                      {[30, 45, 60, 90, 120].map((n) => (
                        <option key={n} value={n}>
                          {n} 分钟
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  需要安排的分钟数
                  <input
                    type="number"
                    disabled={busy || applyUnknown || committed}
                    min="1"
                    max="10080"
                    placeholder="根据任务预计工时和已排时间计算"
                    value={minutes}
                    onChange={(e) => {
                      setMinutes(e.target.value)
                      setPreview(null)
                    }}
                  />
                </label>
                <div className="plan-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={weekdaysOnly}
                      disabled={busy || applyUnknown || committed}
                      onChange={(e) => {
                        setWeekdaysOnly(e.target.checked)
                        setPreview(null)
                        setError('')
                      }}
                    />
                    仅工作日（周一至周五）
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={spreadAcrossDays}
                      disabled={busy || applyUnknown || committed}
                      onChange={(e) => {
                        setSpreadAcrossDays(e.target.checked)
                        setPreview(null)
                        setError('')
                      }}
                    />
                    分散到多天
                  </label>
                </div>
                <p>在每天 09:00–18:00 的空档内安排，最晚到任务截止时间。</p>
                {preview && (
                  <div className="plan-result" role="status">
                    {preview.events.map((e) => (
                      <div key={e.startAt}>
                        {format(e.startAt)} — {format(e.endAt).split(' ').pop()}
                      </div>
                    ))}
                    <strong>
                      {preview.events.length} 段，共{' '}
                      {preview.requestedMinutes - preview.remainingMinutes} 分钟
                    </strong>
                    {preview.remainingMinutes > 0 && (
                      <p>
                        还有 {preview.remainingMinutes}{' '}
                        分钟未排入，可调整日期再试。
                      </p>
                    )}
                  </div>
                )}
                {error && <p role="alert">{error}</p>}
                <div className="plan-actions">
                  {preview && !applyUnknown && !committed && (
                    <button
                      type="button"
                      disabled={busy || applyUnknown || committed}
                      onClick={() => setPreview(null)}
                    >
                      重新预览
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={
                      busy || (preview !== null && preview.events.length === 0)
                    }
                  >
                    {busy
                      ? '处理中…'
                      : committed
                        ? '重新读取'
                        : applyUnknown
                          ? '核实并重试保存'
                          : preview
                        ? '确认写入日历'
                        : '预览可用时间'}
                  </button>
                </div>
              </>
            )}
          </form>
        </dialog>
      )}
    </>
  )
}
