import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Flag,
  ListTodo,
  Plus,
} from "lucide-react";
import {
  active,
  addDay,
  dayOf,
  durationLabel,
  eventsOn,
  shortDay,
  startOfDay,
  statusNames,
  timeOf,
  weekday,
  type CalendarEvent,
  type Settings,
  type Task,
} from "./model";
import { DeadlineCard, Empty, PanelTitle, TaskRow } from "./dashboard";
import "./overview.css";

type OverviewProps = {
  day: string;
  select: (day: string) => void;
  now: number;
  settings: Settings;
  tasks: Task[];
  events: CalendarEvent[];
  editTask: (task: Task) => void;
  editEvent: (event: CalendarEvent) => void;
  createTask: (day: string) => void;
  createEvent: (day: string) => void;
  go: (page: "tasks" | "calendar" | "deadlines") => void;
  toggle: (task: Task) => void;
};

const pending = (task: Task) =>
  task.tags.some((tag) => tag === "待确认约课" || tag === "可约时间");

function datedTasks(
  tasks: Task[],
  events: CalendarEvent[],
  day: string,
  zone: string,
) {
  const scheduled = new Set(
    events.map((event) => event.taskId).filter(Boolean),
  );
  return tasks.filter(
    (task) =>
      !scheduled.has(task.id) &&
      ((task.startAt && dayOf(task.startAt, zone) === day) ||
        (task.dueAt && dayOf(task.dueAt, zone) === day)),
  );
}

function occupied(events: CalendarEvent[], begin: number, end: number) {
  let until = begin,
    total = 0;
  for (const event of events) {
    const left = Math.max(begin, until, Date.parse(event.startAt));
    const right = Math.min(end, Date.parse(event.endAt));
    total += Math.max(0, right - left);
    until = Math.max(until, right);
  }
  return total;
}

function EventCard({
  event,
  task,
  day,
  zone,
  now,
  edit,
}: {
  event: CalendarEvent;
  task?: Task;
  day: string;
  zone: string;
  now: number;
  edit: (event: CalendarEvent) => void;
}) {
  const first = Date.parse(startOfDay(day, zone)),
    last = Date.parse(startOfDay(addDay(day, 1), zone));
  const begin = Date.parse(event.startAt),
    end = Date.parse(event.endAt);
  const timeRange =
    (begin < first ? "00:00" : timeOf(begin, zone)) +
    "–" +
    (end >= last ? "24:00" : timeOf(end, zone));
  const crossing = begin < first || end > last;
  const state =
    task && !active(task)
      ? statusNames[task.status]
      : end <= now
        ? "已结束"
        : begin <= now
          ? "进行中"
          : "已确认";
  return (
    <button
      className="agenda-card confirmed"
      onClick={() => edit(event)}
      data-event-id={event.id}
      aria-label={timeRange + " " + event.title + " " + state}
    >
      <span className="agenda-time">{timeRange}</span>
      <strong>{event.title}</strong>
      {crossing && (
        <span className="agenda-crossing">
          跨日 · {shortDay(dayOf(begin, zone))} {timeOf(begin, zone)} 至{" "}
          {shortDay(dayOf(end, zone))} {timeOf(end, zone)}
        </span>
      )}
      <span className="agenda-status">{state}</span>
    </button>
  );
}

function TaskCard({
  task,
  day,
  zone,
  edit,
}: {
  task: Task;
  day: string;
  zone: string;
  edit: (task: Task) => void;
}) {
  const tentative = active(task) && pending(task);
  const starts = task.startAt && dayOf(task.startAt, zone) === day;
  const due = task.dueAt && dayOf(task.dueAt, zone) === day;
  return (
    <button
      className={
        "agenda-card " +
        (tentative ? "tentative" : "dated-task") +
        (!active(task) ? " inactive" : "")
      }
      data-task-id={task.id}
      onClick={() => edit(task)}
    >
      <span className="agenda-status">
        {active(task) && tentative ? "待确认" : statusNames[task.status]}
        {tentative && <span>可约时间</span>}
      </span>
      <strong>{task.title}</strong>
      {!tentative && (
        <span className="agenda-task-time">
          {starts && <span>{timeOf(task.startAt!, zone)} 开始</span>}
          {due && <span>{timeOf(task.dueAt!, zone)} 截止</span>}
        </span>
      )}
    </button>
  );
}

export function Dashboard({
  day,
  select,
  now,
  settings,
  tasks,
  events,
  editTask,
  editEvent,
  createTask,
  createEvent,
  go,
  toggle,
}: OverviewProps) {
  const [length, setLength] = useState(5);
  const scroller = useRef<HTMLDivElement>(null);
  const zone = settings.timezone,
    today = dayOf(now, zone);
  const days = Array.from({ length }, (_, index) => addDay(day, index));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const todayEvents = eventsOn(events, today, zone);
  const todayPlaced = new Set([
    ...todayEvents.map((event) => event.taskId),
    ...datedTasks(tasks, todayEvents, today, zone).map((task) => task.id),
  ]);
  const ongoing = days.includes(today)
    ? tasks.filter((task) => {
        if (!active(task) || todayPlaced.has(task.id)) return false;
        const begins = task.startAt && dayOf(task.startAt, zone);
        if (begins && begins > today) return false;
        return (
          (begins && begins < today) ||
          (task.dueAt && dayOf(task.dueAt, zone) < today) ||
          task.status === "in_progress"
        );
      })
    : [];
  const deadlines = tasks
    .filter((task) => active(task) && task.dueAt && !pending(task))
    .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!));
  useEffect(() => {
    scroller.current?.scrollTo({ left: 0 });
  }, [day, length]);
  return (
    <>
      <section className="agenda-overview" aria-label="多日日程看板">
        <div className="agenda-toolbar">
          <div className="agenda-range">
            <h2>
              {day.slice(0, 4)} 年 · {shortDay(day)} — {shortDay(days.at(-1)!)}
            </h2>
            <label className="agenda-date-picker">
              <CalendarDays size={14} />
              <input
                aria-label="看板起始日期"
                type="date"
                value={day}
                onChange={(event) => {
                  if (event.target.value) select(event.target.value);
                }}
              />
            </label>
          </div>
          <div className="agenda-controls">
            <div className="agenda-switch" role="group" aria-label="展示天数">
              {[5, 7].map((count) => (
                <button
                  key={count}
                  aria-pressed={length === count}
                  onClick={() => setLength(count)}
                >
                  {count} 天
                </button>
              ))}
            </div>
            <div className="agenda-paging">
              <button
                aria-label={"前 " + length + " 天"}
                onClick={() => select(addDay(day, -length))}
              >
                <ChevronLeft size={16} />
              </button>
              <button onClick={() => select(today)}>回今天</button>
              <button
                aria-label={"后 " + length + " 天"}
                onClick={() => select(addDay(day, length))}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </div>
        <div className="agenda-legend">
          <span>
            <i className="legend-confirmed" />
            已确认日程
          </span>
          <span>
            <i className="legend-tentative" />
            待确认约课
          </span>
          <span className="agenda-zone">
            {zone} · {timeOf(now, zone)}
          </span>
        </div>
        <div
          className="agenda-scroll"
          ref={scroller}
          tabIndex={0}
          aria-label={"连续 " + length + " 天，窄屏可左右滑动"}
        >
          <div
            className="agenda-board"
            style={{ "--agenda-days": length } as CSSProperties}
          >
            {days.map((date) => {
              const scheduled = eventsOn(events, date, zone);
              const work = datedTasks(tasks, scheduled, date, zone);
              const items = [
                ...scheduled.map((event) => ({
                  key: "event-" + event.id,
                  time: Date.parse(event.startAt),
                  node: (
                    <EventCard
                      event={event}
                      task={taskById.get(event.taskId || "")}
                      day={date}
                      zone={zone}
                      now={now}
                      edit={editEvent}
                    />
                  ),
                })),
                ...work.map((task) => ({
                  key: "task-" + task.id,
                  time: Date.parse(
                    task.startAt && dayOf(task.startAt, zone) === date
                      ? task.startAt
                      : task.dueAt!,
                  ),
                  node: (
                    <TaskCard
                      task={task}
                      day={date}
                      zone={zone}
                      edit={editTask}
                    />
                  ),
                })),
              ].sort((a, b) => a.time - b.time || a.key.localeCompare(b.key));
              const used = occupied(
                scheduled,
                Date.parse(startOfDay(date, zone)),
                Date.parse(startOfDay(addDay(date, 1), zone)),
              );
              return (
                <section
                  className={"agenda-day" + (date === today ? " is-today" : "")}
                  data-day={date}
                  aria-label={date + " " + weekday(date)}
                  key={date}
                >
                  <header className="agenda-day-heading">
                    <div>
                      <span>{weekday(date)}</span>
                      {date === today && <em>今天</em>}
                    </div>
                    <h3>
                      <b>{Number(date.slice(8))}</b>
                      <span>{Number(date.slice(5, 7))} 月</span>
                    </h3>
                    <p className="agenda-booked">
                      {scheduled.length
                        ? scheduled.length + " 项日程 · " + durationLabel(used)
                        : "暂无已确认日程"}
                    </p>
                  </header>
                  <div className="agenda-items">
                    {items.map((item) => (
                      <div key={item.key}>{item.node}</div>
                    ))}
                    {!items.length && (
                      <p className="agenda-empty">这一天还没有安排</p>
                    )}
                  </div>
                  <div className="agenda-day-actions">
                    <button
                      title={"新建 " + date + " 日程"}
                      onClick={() => createEvent(date)}
                    >
                      <Plus size={13} />
                      日程
                    </button>
                    <button
                      title={"新建 " + date + " 任务"}
                      onClick={() => createTask(date)}
                    >
                      <Plus size={13} />
                      任务
                    </button>
                  </div>
                </section>
              );
            })}
          </div>
        </div>
        <p className="agenda-footnote">
          待确认约课保留原始可约范围，确认后再安排日程。
        </p>
      </section>
      {ongoing.length > 0 && (
        <section className="panel agenda-ongoing" aria-label="今日待跟进">
          <PanelTitle
            title="今日待跟进"
            icon={<ListTodo size={17} />}
            count={ongoing.length}
            action={
              <button className="text-btn" onClick={() => go("tasks")}>
                全部任务
                <ArrowRight size={13} />
              </button>
            }
          />
          <div className="task-list">
            {ongoing.map((task) => (
              <TaskRow
                key={task.id}
                t={task}
                zone={zone}
                toggle={toggle}
                edit={editTask}
              />
            ))}
          </div>
        </section>
      )}
      <section className="panel">
        <PanelTitle
          title="近期截止"
          icon={<Flag size={16} />}
          action={
            <button className="text-btn" onClick={() => go("deadlines")}>
              查看看板
              <ArrowRight size={14} />
            </button>
          }
        />
        {deadlines.length ? (
          <div className="deadline-deck">
            {deadlines.slice(0, 3).map((task) => (
              <DeadlineCard
                key={task.id}
                t={task}
                zone={zone}
                now={now}
                days={settings.urgentDays}
                edit={editTask}
              />
            ))}
          </div>
        ) : (
          <Empty
            icon={<Flag />}
            action="设置截止任务"
            onAction={() => createTask(day)}
          >
            还没有需要追踪的截止时间
          </Empty>
        )}
      </section>
    </>
  );
}
