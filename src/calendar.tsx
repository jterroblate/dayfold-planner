import { useRef, useState, type ReactNode, type DragEvent } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import {
  addDay,
  addMonth,
  dayOf,
  eventsOn,
  monthDays,
  pad,
  shortDay,
  timeOf,
  toISO,
  errorText,
  weekDays,
  type CalendarEvent,
} from './model'
export function MiniCalendar({
  day,
  select,
  today,
  events,
  zone,
}: {
  day: string
  select: (day: string) => void
  today: string
  events: CalendarEvent[]
  zone: string
}) {
  const [month, setMonth] = useState(day)
  const [prev, setPrev] = useState(day)
  if (prev !== day) {
    setPrev(day)
    setMonth(day)
  }
  return (
    <div className="mini-calendar">
      <div className="mini-title">
        <b>
          {month.slice(0, 4)} 年 {Number(month.slice(5, 7))} 月
        </b>
        <span className="spacer" />
        <button
          className="icon-btn"
          onClick={() => setMonth(addMonth(month, -1))}
          aria-label="上个月"
        >
          <ChevronLeft size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => setMonth(addMonth(month, 1))}
          aria-label="下个月"
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="mini-grid">
        {Array.from('一二三四五六日').map((w) => (
          <small key={w}>{w}</small>
        ))}
        {monthDays(month).map((d) => (
          <button
            aria-label={d}
            aria-pressed={day === d}
            className={[
              d.slice(0, 7) !== month.slice(0, 7) ? 'outside' : '',
              day === d ? 'selected' : '',
              d === today ? 'today' : '',
            ].join(' ')}
            key={d}
            onClick={() => select(d)}
          >
            {Number(d.slice(8))}
            {events.some((e) => dayOf(e.startAt, zone) === d) && <i />}
          </button>
        ))}
      </div>
    </div>
  )
}
type CalendarProps = {
  day: string
  change: (s: string) => void
  today: string
  zone: string
  events: CalendarEvent[]
  edit: (e: CalendarEvent, note?: string) => void
  create: (day: string, hour?: number) => void
  planner: ReactNode
}
export function CalendarScreen({
  day,
  change,
  today,
  zone,
  events,
  edit,
  create,
  planner,
}: CalendarProps) {
  const [mode, setMode] = useState<'月' | '周' | '日'>('月')
  const [first, last] = [weekDays(day)[0], weekDays(day)[6]]
  const title =
    mode === '月'
      ? day.slice(0, 4) + ' 年 ' + Number(day.slice(5, 7)) + ' 月'
      : mode === '周'
        ? shortDay(first) + ' — ' + shortDay(last)
        : shortDay(day)
  const step = (i: number) =>
    change(
      mode === '月'
        ? addMonth(day, i)
        : addDay(day, i * (mode === '周' ? 7 : 1)),
    )
  const days = mode === '日' ? [day] : weekDays(day)
  const listed = days.map((d) => eventsOn(events, d, zone))
  const minute = (iso: string) => {
    const [h, m] = timeOf(iso, zone).split(':').map(Number)
    return h * 60 + m
  }
  const firstHour = Math.min(
    8,
    ...listed.flatMap((evs, i) =>
      evs.map((e) =>
        dayOf(e.startAt, zone) < days[i]
          ? 0
          : Math.floor(minute(e.startAt) / 60),
      ),
    ),
  )
  const lastHour = Math.min(
    24,
    Math.max(
      20,
      ...listed.flatMap((evs, i) =>
        evs.map((e) =>
          dayOf(e.endAt, zone) > days[i] ? 24 : Math.ceil(minute(e.endAt) / 60),
        ),
      ),
    ),
  )
  const hours = Array.from(
    { length: lastHour - firstHour },
    (_, i) => i + firstHour,
  )
  const dragged = useRef<CalendarEvent | null>(null)
  const [dragDay, setDragDay] = useState('')
  const [dragError, setDragError] = useState('')
  function moveEvent(drop: DragEvent<HTMLDivElement>, targetDay: string) {
    if (!dragged.current) return
    drop.preventDefault()
    const record = dragged.current
    dragged.current = null
    setDragDay('')
    setDragError('')
    const rect = drop.currentTarget.getBoundingClientRect()
    const stepMinutes = 15
    const spanMinutes = (lastHour - firstHour) * 60
    const offset = Math.max(
      0,
      Math.min(
        spanMinutes - stepMinutes,
        Math.floor(
          (((drop.clientY - rect.top) / rect.height) * spanMinutes) /
            stepMinutes,
        ) * stepMinutes,
      ),
    )
    const targetMinute = firstHour * 60 + offset
    const local =
      targetDay +
      'T' +
      pad(Math.floor(targetMinute / 60)) +
      ':' +
      pad(targetMinute % 60)
    try {
      const startAt = toISO(local, zone)!
      const duration = Date.parse(record.endAt) - Date.parse(record.startAt)
      const endAt = new Date(Date.parse(startAt) + duration).toISOString()
      edit(
        { ...record, startAt, endAt },
        '请核对拖动后的开始和结束时间，再保存改期。',
      )
    } catch (error) {
      setDragError(errorText(error))
    }
  }
  return (
    <section className="panel full-calendar">
      <div className="calendar-toolbar">
        <div className="button-row">
          <button
            className="icon-btn"
            aria-label="上一页"
            onClick={() => step(-1)}
          >
            <ChevronLeft size={18} />
          </button>
          <h2>{title}</h2>
          <button
            className="icon-btn"
            aria-label="下一页"
            onClick={() => step(1)}
          >
            <ChevronRight size={18} />
          </button>
          <button className="btn compact" onClick={() => change(today)}>
            今天
          </button>
        </div>
        <div className="button-row">
          {planner}
          <div className="switcher">
            {(['月', '周', '日'] as const).map((m) => (
              <button
                aria-pressed={m === mode}
                key={m}
                onClick={() => setMode(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>
      {dragError && (
        <p className="error" role="alert">
          {dragError}
        </p>
      )}
      {mode === '月' ? (
        <div className="month-grid">
          {Array.from('一二三四五六日').map((w) => (
            <div key={w} className="weekday">
              周{w}
            </div>
          ))}
          {monthDays(day).map((d) => {
            const items = eventsOn(events, d, zone)
            return (
              <div
                key={d}
                className={
                  'month-cell ' +
                  (d === today ? 'current ' : '') +
                  (d.slice(0, 7) !== day.slice(0, 7) ? 'outside' : '')
                }
              >
                <button
                  title={'查看 ' + d + ' 的日程'}
                  className="day-number"
                  onClick={() => {
                    change(d)
                    setMode('日')
                  }}
                >
                  {Number(d.slice(8))}
                </button>
                <button
                  title="新建日程"
                  aria-label={'在 ' + d + ' 新建日程'}
                  className="cell-add"
                  onClick={() => create(d)}
                >
                  <Plus size={13} />
                </button>
                {items.slice(0, 3).map((e) => (
                  <button
                    key={e.id}
                    className="event-chip"
                    onClick={() => edit(e)}
                  >
                    {timeOf(e.startAt, zone)} {e.title}
                  </button>
                ))}
                {items.length > 3 && (
                  <button
                    className="more"
                    onClick={() => {
                      change(d)
                      setMode('日')
                    }}
                  >
                    另 {items.length - 3} 项
                  </button>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="time-scroll">
          <div
            className={'time-grid ' + (mode === '周' ? 'week-mode' : '')}
            style={{
              gridTemplateColumns:
                '44px repeat(' + days.length + ',minmax(0,1fr))',
            }}
          >
            <div className="time-label-head" />
            {days.map((d) => (
              <div
                className={'time-day-head ' + (d === today ? 'current' : '')}
                key={d}
              >
                {shortDay(d)}{' '}
                <small>
                  周{'日一二三四五六'[new Date(d + 'T12:00').getDay()]}
                </small>
              </div>
            ))}
            <div className="hour-labels">
              {hours.map((h) => (
                <span key={h}>{pad(h)}:00</span>
              ))}
            </div>
            {days.map((d, i) => {
              const evs = listed[i]
              const lanes: CalendarEvent[][] = []
              const layout = evs.map((e) => {
                let lane = lanes.findIndex((items) =>
                  items.every(
                    (o) => o.endAt <= e.startAt || o.startAt >= e.endAt,
                  ),
                )
                if (lane === -1) lane = lanes.length
                ;(lanes[lane] ??= []).push(e)
                return { e, lane }
              })
              return (
                <div
                  key={d}
                  className={'time-col ' + (dragDay === d ? 'drag-over' : '')}
                  onDragOver={(event) => {
                    if (dragged.current) {
                      event.preventDefault()
                      event.dataTransfer.dropEffect = 'move'
                      setDragDay(d)
                    }
                  }}
                  onDrop={(event) => moveEvent(event, d)}
                >
                  {hours.map((h) => (
                    <button
                      key={h}
                      aria-label={d + ' ' + h + '点新建日程'}
                      className="hour-slot"
                      onClick={() => create(d, h)}
                    />
                  ))}
                  {layout.map(({ e, lane }) => {
                    const from =
                        dayOf(e.startAt, zone) < d ? 0 : minute(e.startAt),
                      to = dayOf(e.endAt, zone) > d ? 1440 : minute(e.endAt)
                    const concurrent = layout.filter(
                      (x) => x.e.startAt < e.endAt && x.e.endAt > e.startAt,
                    )
                    const width =
                      100 / (Math.max(...concurrent.map((x) => x.lane)) + 1)
                    return (
                      <button
                        className="time-event"
                        draggable
                        onDragStart={(event) => {
                          dragged.current = e
                          event.dataTransfer.effectAllowed = 'move'
                          event.dataTransfer.setData('text/plain', e.title)
                        }}
                        onDragEnd={() => {
                          dragged.current = null
                          setDragDay('')
                        }}
                        style={{
                          top: (from - firstHour * 60) * 0.8,
                          height: Math.max(17, (to - from) * 0.8 - 2),
                          left: lane * width + '%',
                          width: 'calc(' + width + '% - 3px)',
                        }}
                        key={e.id}
                        onClick={() => edit(e)}
                        title={e.title + ' · 拖动改期，点击编辑'}
                      >
                        <b>
                          {timeOf(e.startAt, zone)}–{timeOf(e.endAt, zone)}
                        </b>
                        <span>{e.title}</span>
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
