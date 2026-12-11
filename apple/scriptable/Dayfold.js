// 时序日程 · Scriptable 主屏幕小组件
// 参数：today、deadline、tomorrow、+0 至 +6 或 YYYY-MM-DD。
const widget = new ListWidget()
const homeFamilies = ['small', 'medium', 'large', 'extraLarge', 'extraLargePortrait']
let family = !config.runsInWidget && homeFamilies.includes(args.queryParameters?.family)
  ? args.queryParameters.family : config.widgetFamily || (!config.runsInWidget ? 'large' : null)
// An older App must build the fallback layout before presenting its preview.
// Device.screenSize() is the screen, not the widget's measured frame.
if (!config.runsInWidget &&
    ((family === 'extraLargePortrait' && typeof widget.presentExtraLargePortrait !== 'function') ||
     (family === 'extraLarge' && typeof widget.presentExtraLarge !== 'function'))) family = 'large'
const small = family === 'small'
const portrait = family === 'extraLargePortrait'
const wide = family === 'extraLarge'
const large = family === 'large' || portrait || wide
const medium = family === 'medium'
const now = Date.now()
let webOrigin = null
const appearance = (light, dark) =>
  Color.dynamic(new Color(light), new Color(dark))
const paper = appearance('#F8F7F3', '#20251F')
const ink = appearance('#28322D', '#E5EAE1')
const muted = appearance('#687168', '#ACB5A7')
const green = appearance('#3B7356', '#A5C9AD')
const clay = appearance('#6B6F67', '#B8C0B1')
const danger = appearance('#B42318', '#FF9B92')
const soft = appearance('#E5EDE3', '#314236')
const statusFill = appearance('#EEEDE7', '#353C32')
const rule = appearance('#E5E6DE', '#3B4338')
const canvas = widgetCanvas()
widget.backgroundColor = paper
widget.setPadding(large ? 12 : small ? 10 : 9, large ? 14 : 12, large ? 10 : 8, large ? 14 : 12)
const statuses = {
  todo: '待办',
  in_progress: '进行中',
  completed: '已完成',
  cancelled: '已取消',
}

function text(parent, string, size, color = ink, weight = 'regular') {
  const item = parent.addText(String(string))
  item.textColor = color
  item.font =
    weight === 'bold'
      ? Font.boldSystemFont(size)
      : weight === 'semibold' && typeof Font.semiboldSystemFont === 'function'
        ? Font.semiboldSystemFont(size)
      : weight === 'medium'
        ? Font.mediumSystemFont(size)
        : Font.systemFont(size)
  item.lineLimit = 1
  item.textOpacity = 1
  // Keep readable type sizes; titles truncate instead of shrinking the whole row.
  item.minimumScaleFactor = 1
  return item
}
function row(parent) {
  const stack = parent.addStack()
  stack.layoutHorizontally()
  stack.centerAlignContent()
  return stack
}
function column(parent) {
  const stack = parent.addStack()
  stack.layoutVertically()
  return stack
}
function ruleLine(parent) {
  const line = parent.addStack()
  line.size = new Size(0, 0.5)
  line.backgroundColor = rule
}
function widgetCanvas() {
  // Published HIG reference sizes. Unknown/new screens use the conservative
  // 329×345 profile; no guessed device-specific dimensions are treated as fact.
  const fallback = small ? [155, 155] : portrait ? [329, 550] : wide ? [634, 300] : large ? [329, 345] : [329, 155]
  try {
    const screen = Device.screenSize()
    const key = [Math.min(screen.width, screen.height), Math.max(screen.width, screen.height)].join('x')
    const sizes = {
      '320x568': [141, 292, 311], '375x667': [148, 321, 324],
      '360x780': [155, 329, 345], '375x812': [155, 329, 345],
      '390x844': [158, 338, 354], '393x852': [158, 338, 354],
      '414x736': [159, 348, 357], '414x896': [169, 360, 379],
      '428x926': [170, 364, 382], '430x932': [170, 364, 382],
    }[key]
    // Extra-large layouts use auto-width stacks and flexible section spacing.
    // Their conservative budgets are not claims about a native measured frame.
    if (sizes && !wide) return { width: small ? sizes[0] : sizes[1], height: portrait ? 550 : large ? sizes[2] : medium && key === '414x736' ? 157 : sizes[0] }
  } catch { /* Older runtimes and unknown devices keep the baseline profile. */ }
  return { width: fallback[0], height: fallback[1] }
}
function statusPill(parent, label, active = false, urgent = false, fontSize = 9) {
  const pill = row(parent)
  pill.setPadding(1, 4, 1, 4)
  pill.cornerRadius = 5
  pill.backgroundColor = active ? soft : statusFill
  const name = text(pill, label, fontSize, urgent ? danger : active ? green : clay)
  if (label === '待确认') {
    name.textColor = ink
    name.textOpacity = 0.70
  }
  return pill
}
let currentParameter = 'today'
let currentDateRange = null
function syncFooter(status) {
  const footer = row(widget)
  const stamp = text(footer, status, 10, muted)
  stamp.lineLimit = small ? 2 : 1
  if (currentDateRange && !small) {
    footer.addSpacer(8)
    text(footer, currentDateRange, 9, muted)
  }
  let interactive = true
  try { interactive = Number.parseInt(Device.systemVersion(), 10) >= 17 } catch {}
  const native = interactive &&
    (typeof footer.setAction === 'function' || typeof footer.addRefreshButton === 'function')
  // Older small widgets have only one URL target; keep their webpage editor.
  if (small && !native) return
  footer.addSpacer()
  const control = row(footer)
  control.size = new Size(native ? 50 : 60, 20)
  control.setPadding(0, 0, 0, 0)
  control.backgroundColor = paper
  try {
    if (native && typeof control.setAction === 'function') {
      // The action reruns this read-only render in place; no business mutation.
      control.setAction('刷新日程', { id: 'dayfold-refresh' })
      text(control, '↻ 刷新', 11, green, 'medium')
      return
    }
    if (native && typeof control.addRefreshButton === 'function') {
      control.addRefreshButton('刷新')
      return
    }
  } catch { /* An unavailable interactive control can still open the script. */ }
  if (small) {
    control.size = new Size(0, 0)
    control.setPadding(0, 0, 0, 0)
    control.backgroundColor = paper
    return
  }
  const run = URLScheme.forRunningScript()
  control.url = run + (run.includes('?') ? '&' : '?') +
    'widgetParameter=' + encodeURIComponent(currentParameter) +
    '&family=' + encodeURIComponent(homeFamilies.includes(family) ? family : 'large')
  text(control, '打开刷新', 9, green, 'medium')
}
function localDay(value, zone) {
  return new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: zone,
  }).format(new Date(value))
}
function clock(value, zone) {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: zone,
    hourCycle: 'h23',
  }).format(new Date(value))
}
function shift(day, offset) {
  return new Date(Date.parse(day + 'T12:00:00Z') + offset * 86400000)
    .toISOString()
    .slice(0, 10)
}
function weekday(day) {
  return '星期' + '日一二三四五六'[new Date(day + 'T12:00:00Z').getUTCDay()]
}
function monthDay(day) {
  return Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日'
}
function selectedDate(param, today) {
  if (!param || param === 'today') return today
  if (param === 'tomorrow') return shift(today, 1)
  if (/^\+[0-6]$/.test(param)) return shift(today, Number(param))
  if (
    /^\d{4}-\d{2}-\d{2}$/.test(param) &&
    Number.isFinite(Date.parse(param + 'T12:00:00Z')) &&
    shift(param, 0) === param
  )
    return param
  throw Error('参数可填 today、deadline、tomorrow、+0 至 +6 或 YYYY-MM-DD')
}
function dateline(parent, day, smallDate) {
  const head = row(parent)
  text(head, monthDay(day), smallDate ? 15 : 17, ink, 'bold')
  head.addSpacer(6)
  text(head, weekday(day).replace('星期', '周'), 10.5, muted)
}
function detailURL(date, view = 'day') {
  if (webOrigin)
    return webOrigin + '/?view=' + (view === 'deadline' ? 'deadlines' : 'today') +
      '&date=' + encodeURIComponent(date)
  const run = URLScheme.forRunningScript()
  return (
    run +
    (run.includes('?') ? '&' : '?') +
    'view=' +
    view +
    '&date=' +
    encodeURIComponent(date)
  )
}
function monthGrid(parent, selected, marked, available, view = 'day') {
  const accent = green
  const pane = column(parent)
  pane.size = new Size(105, 0)
  text(
    pane,
    selected.slice(0, 4) + '年' + Number(selected.slice(5, 7)) + '月',
    11,
    ink,
    'bold',
  )
  pane.addSpacer(4)
  function cell(parent, value, fill, color, bold) {
    const box = row(parent)
    box.size = new Size(15, canvas.height < 150 ? 11.5 : 12)
    if (fill) {
      box.backgroundColor = fill
      box.cornerRadius = 4
    }
    box.addSpacer()
    text(box, value, 9.5, color, bold ? 'bold' : 'regular')
    box.addSpacer()
    return box
  }
  const labels = row(pane)
  for (const name of '一二三四五六日') cell(labels, name, null, muted, false)
  const first = selected.slice(0, 8) + '01'
  const start = shift(
    first,
    -((new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7),
  )
  for (let w = 0; w < 6; w++) {
    const line = row(pane)
    for (let d = 0; d < 7; d++) {
      const date = shift(start, w * 7 + d)
      const inside = date.slice(0, 7) === selected.slice(0, 7)
      const chosen = date === selected
      const box = cell(
        line,
        inside ? Number(date.slice(8)) : '',
        chosen ? accent : inside && marked.has(date) ? soft : null,
        chosen ? appearance('#FFFFFF', '#101318') : inside && marked.has(date) ? green : muted,
        chosen,
      )
      if (inside && available.has(date)) box.url = detailURL(date, view)
    }
  }
}
function entries(group, today, zone, currentTime, compact) {
  const isToday = group.day === today
  const events = group.events.map((e) => {
    const spanning = localDay(e.startAt, zone) < group.day
    const prefix = spanning ? '跨日' : clock(e.startAt, zone)
    const ongoing =
      isToday &&
      Date.parse(e.startAt) <= currentTime &&
      currentTime < Date.parse(e.endAt)
    return {
      title: e.title,
      when: prefix,
      detail: statuses[e.status] || (ongoing ? '进行中' : '日程'),
      event: true,
      tentative: e.tentative === true && !['completed', 'cancelled'].includes(e.status),
      status: e.status,
      ongoing,
      state: ['completed', 'cancelled'].includes(e.status)
        ? statuses[e.status]
        : Date.parse(e.endAt) <= currentTime ? '已结束' : ongoing ? '进行中' : '已确认',
      terminal: ['completed', 'cancelled'].includes(e.status),
      instant: e.startAt,
      end: e.endAt,
    }
  })
  const roles = {
    due: '截止',
    start: '开始',
    overdue: '逾期',
    ongoing: '进行中',
    started: '已开始',
  }
  const tasks = group.tasks.map((t) => {
    const terminal = ['completed', 'cancelled'].includes(t.status)
    const tentative = t.tentative === true && !terminal
    const parts = tentative ? t.title.split('｜') : []
    const range = parts.length > 1 ? parts.slice(1).join('｜').split('（')[0].trim() : ''
    return {
    title: range ? parts[0].replace(/可约$/, '') : t.title,
    fullTitle: t.title,
    when: range || (t.at
      ? clock(t.at, zone)
      : roles[t.role] || statuses[t.status] || '待办'),
    detail: tentative ? '待确认' : [t.at ? roles[t.role] : '', statuses[t.status]]
      .filter(Boolean)
      .join(' · '),
    instant: t.at || null,
    status: t.status,
    ongoing: t.status === 'in_progress',
    role: t.role,
    terminal,
    deadline: t.role === 'due' || t.role === 'overdue',
    task: true,
    tentative,
  }})
  const items = [...events, ...tasks].sort((a, b) =>
    a.instant && b.instant
      ? Date.parse(a.instant) - Date.parse(b.instant)
      : a.instant
        ? -1
        : b.instant
          ? 1
          : 0,
  )
  if (!compact || !isToday) return items
  const upcoming = items.filter(
    (item) => item.task || Date.parse(item.end) > currentTime,
  )
  // Preserve the actual calendar order on the larger displays; pick current work first on small.
  return upcoming.length ? upcoming : items.slice(-1)
}
function groupsFor(feed) {
  const legacy = {
    day: feed.day,
    events: feed.events.filter((e) => Date.parse(e.endAt) > now),
    tasks: feed.tasks,
    eventCount: feed.eventCount,
    taskCount: feed.taskCount,
  }
  return Array.isArray(feed.days) && feed.days.length ? feed.days : [legacy]
}
function agendaOrder(items) {
  const priority = item => item.terminal || (item.event && Date.parse(item.end) <= now) ? 3
    : item.ongoing ? 0 : item.instant ? 1 : 2
  return [...items].sort((a, b) => priority(a) - priority(b) ||
    (a.instant && b.instant ? Date.parse(a.instant) - Date.parse(b.instant) : 0))
}
function agendaTime(item, date, zone, expanded) {
  if (!item.end) return item.when
  const begin = expanded && item.when === '跨日' ? '00:00' : item.when
  return begin + '–' + (localDay(item.end, zone) > date ? '24:00' : clock(item.end, zone))
}
function overflowLabel(day, items, visible) {
  const hidden = Math.max(0, day.eventCount + day.taskCount - visible)
  if (!hidden) return ''
  const tentative = items.slice(visible).filter(item => item.tentative).length
  return '+' + hidden + (tentative === hidden ? ' 待确认' : ' 项')
}
function agendaLabel(item) {
  if (item.terminal) return statuses[item.status] || item.state
  if (item.tentative) return '待确认'
  if (item.event) return item.state === '已结束' || item.ongoing ? item.state : ''
  if (item.role === 'overdue') return '逾期'
  if (item.role === 'due') return '截止'
  if (item.status === 'in_progress') return '进行中'
  return item.role === 'start' ? '开始' : '待办'
}
function agendaColor(item) {
  if (item.terminal || (item.event && Date.parse(item.end) <= now)) return muted
  return ink
}
function itemTone(node, item) {
  if (item.tentative) {
    // Optical de-emphasis, not blur: keep the title, time, state and tap target.
    // Start from the main ink so small pending time text is not faded twice.
    node.textColor = ink
    node.textOpacity = 0.52
  }
  return node
}
function agendaLine(parent, item, date, zone, height, compact = false) {
  const line = row(parent)
  line.size = new Size(0, height)
  const stamp = row(line)
  stamp.size = new Size(compact ? 68 : 74, 0)
  const label = agendaLabel(item)
  const when = agendaTime(item, date, zone, true)
  const time = text(stamp, when, compact ? 9.5 : 10.5,
    item.role === 'overdue' ? danger : muted, 'regular')
  if (typeof Font.monospacedDigitSystemFont === 'function')
    time.font = Font.monospacedDigitSystemFont(compact ? 9.5 : 10.5)
  itemTone(time, item)
  line.addSpacer(compact ? 5 : 7)
  itemTone(text(line, item.title, compact ? (medium ? 11.5 : 11) : 13, agendaColor(item),
    compact || item.tentative || item.terminal || label === '已结束' ? 'regular' : 'medium'), item)
  if (label && !when.includes(label)) {
    line.addSpacer(5)
    statusPill(line, label, label === '进行中', label === '逾期')
  }
  return line
}
function focusLimits(days) {
  const focus = days.filter(day => day.focused)
  for (const day of focus) day.limit = day.items.length ? 1 : 0
  // Parallel columns keep a readable two-line block; horizontal spare space
  // cannot be borrowed to create six vertically stacked blocks in one column.
  const cap = canvas.height < 345 ? 3 : 4
  let remaining = Math.min(7, cap * 2) - focus.reduce((sum, day) => sum + Math.max(1, day.limit), 0)
  while (remaining > 0) {
    const candidate = focus.filter(day => day.limit < Math.min(cap, day.items.length))
      .sort((a, b) => (b.items.length - b.limit) - (a.items.length - a.limit) || a.date.localeCompare(b.date))[0]
    if (!candidate) break
    candidate.limit++
    remaining--
  }
}
function emptyAgenda(group) {
  if (!group) return '尚未同步'
  return group.eventCount + group.taskCount > 0 ? '暂无可显示明细' : '暂无安排'
}
function shortDate(date) {
  return date.slice(5, 7) + '.' + date.slice(8)
}
function dayCaption(date, today, index = 0) {
  if (date === today) return '今天'
  if (date === shift(today, 1)) return '明天'
  if (date === shift(today, 2)) return '后天'
  return index === 0 ? '所选' : '次日'
}
function agendaBlock(parent, item, date, zone, expanded = false) {
  const block = column(parent)
  block.size = new Size(0, expanded ? 32 : 29)
  const meta = row(block)
  meta.size = new Size(0, 13)
  const when = agendaTime(item, date, zone, true), label = agendaLabel(item)
  const time = text(meta, when, expanded ? 10.5 : 9.5, muted)
  if (typeof Font.monospacedDigitSystemFont === 'function') time.font = Font.monospacedDigitSystemFont(expanded ? 10.5 : 9.5)
  itemTone(time, item)
  if (label && !when.includes(label)) {
    meta.addSpacer(5)
    statusPill(meta, label, label === '进行中', label === '逾期')
  }
  block.addSpacer(0.5)
  itemTone(text(block, item.title, expanded ? 15.5 : 13, agendaColor(item), item.tentative ? 'regular' : 'medium'), item)
}
function agendaDays(feed, groups, selected, today) {
  return Array.from({ length: 5 }, (_, offset) => {
    const date = shift(selected, offset), daily = groups.find(group => group.day === date)
    return { date, daily, focused: offset < 2,
      items: daily ? agendaOrder(entries(daily, today, feed.zone, now, false)) : [], limit: 0 }
  })
}
function allocateFocus(days, cap, total) {
  const focus = days.slice(0, 2)
  for (const day of focus) day.limit = Math.min(1, day.items.length)
  let remaining = total - focus.reduce((sum, day) => sum + day.limit, 0)
  while (remaining-- > 0) {
    const day = focus.filter(day => day.limit < Math.min(cap, day.items.length))
      .sort((a, b) => (b.items.length - b.limit) - (a.items.length - a.limit) || a.date.localeCompare(b.date))[0]
    if (!day) break
    day.limit++
  }
}
function portraitAgenda(feed, groups, selected, today) {
  const days = agendaDays(feed, groups, selected, today)
  // Eight detailed focus slots plus three lines per later day, within the
  // conservative portrait budget. More space goes between date sections.
  allocateFocus(days, 5, 8)
  for (const [index, day] of days.entries()) {
    if (index) {
      widget.addSpacer(4)
      ruleLine(widget)
      widget.addSpacer(4)
      widget.addSpacer()
    }
    const section = row(widget)
    section.topAlignContent()
    if (day.daily || webOrigin) section.url = detailURL(day.date)
    const date = column(section)
    date.size = new Size(44, 0)
    text(date, Number(day.date.slice(8)), index < 2 ? 28 : 22,
      index === 0 ? green : index === 1 ? ink : muted, 'semibold')
    if (index < 2) text(date, dayCaption(day.date, today, index), 10.5, index === 0 ? green : ink, 'medium')
    text(date, weekday(day.date).replace('星期', '周'), 10, muted)
    section.addSpacer(12)
    const list = column(section)
    const limit = day.focused ? day.limit : 3
    const visible = day.items.slice(0, limit)
    for (const [i, item] of visible.entries()) {
      if (i) list.addSpacer(day.focused ? 2 : 1)
      if (day.focused) agendaBlock(list, item, day.date, feed.zone, true)
      else agendaLine(list, item, day.date, feed.zone, 18, true)
    }
    if (!visible.length) text(list, emptyAgenda(day.daily), 13, muted).lineLimit = 2
    const overflow = day.daily ? overflowLabel(day.daily, day.items, visible.length) : ''
    // Count lives in the date rail so overflowing details cannot grow the list.
    if (overflow) { date.addSpacer(2); text(date, overflow, 9, muted) }
  }
}
function wideAgenda(feed, groups, selected, today) {
  const days = agendaDays(feed, groups, selected, today)
  const columns = row(widget)
  columns.topAlignContent()
  for (const [index, day] of days.entries()) {
    if (index) {
      columns.addSpacer(8)
      const line = column(columns)
      line.size = new Size(0.5, 210)
      line.backgroundColor = rule
      columns.addSpacer(8)
    }
    // Auto-width columns let the native host allocate the available iPad width.
    const section = column(columns)
    if (day.daily || webOrigin) section.url = detailURL(day.date)
    const heading = row(section)
    text(heading, Number(day.date.slice(8)), index < 2 ? 26 : 22,
      index === 0 ? green : index === 1 ? ink : muted, 'semibold')
    heading.addSpacer(5)
    const caption = column(heading)
    text(caption, index < 2 ? dayCaption(day.date, today, index) : weekday(day.date).replace('星期', '周'), 10.5, muted)
    if (index < 2) text(caption, weekday(day.date).replace('星期', '周'), 9, muted)
    section.addSpacer(10)
    const visible = day.items.slice(0, day.focused ? 5 : 4)
    for (const [i, item] of visible.entries()) {
      if (i) section.addSpacer(2)
      // Reuse the two-line block: complete time and state share the metadata
      // line so a full column of pending items does not consume a third line.
      agendaBlock(section, item, day.date, feed.zone)
    }
    if (!visible.length) text(section, emptyAgenda(day.daily), 11, muted).lineLimit = 2
    const overflow = day.daily ? overflowLabel(day.daily, day.items, visible.length) : ''
    if (overflow) { section.addSpacer(4); text(section, overflow, 9, muted) }
  }
}
function largeAgenda(feed, groups, selected, today) {
  const days = Array.from({ length: 5 }, (_, offset) => {
    const date = shift(selected, offset), daily = groups.find(group => group.day === date)
    const items = daily ? agendaOrder(entries(daily, today, feed.zone, now, false)) : []
    return { date, daily, focused: offset < 2, items, limit: Math.min(2, items.length) }
  })
  focusLimits(days)
  const compact = canvas.height < 345
  const dense = days.slice(2).reduce((sum, day) => sum + Math.max(1, Math.min(2, day.items.length)), 0) > 4
  const tight = compact || dense
  const blockGap = tight ? 1 : 3
  const dateHeight = compact ? 26 : 28, dateGap = compact ? 4 : 6
  const pair = row(widget)
  pair.topAlignContent()
  pair.addSpacer()
  const contentWidth = Math.max(244, canvas.width - 28)
  const columnWidth = (contentWidth - 16.5) / 2
  const maxRows = Math.max(1, days[0].limit, days[1].limit)
  const columnHeight = Math.max(compact ? 96 : 108, dateHeight + dateGap + maxRows * 29 + (maxRows - 1) * blockGap)
  for (const [index, day] of days.slice(0, 2).entries()) {
    const section = column(pair)
    // Natural-height columns remove unused internal height from shorter days.
    // Only the separator reserves the shared block height; both dates start at
    // the same top edge rather than relying on a short fixed-height column.
    section.size = new Size(columnWidth, 0)
    section.topAlignContent()
    if (day.daily || webOrigin) section.url = detailURL(day.date)
    const header = row(section)
    header.size = new Size(0, dateHeight)
    text(header, Number(day.date.slice(8)), compact ? 23 : 25, index === 0 ? green : muted, 'bold')
    header.addSpacer(4)
    if (index === 0) {
      const capsule = statusPill(header, dayCaption(day.date, today, index), true, false, 11)
      capsule.setPadding(2, 5, 2, 5)
      capsule.cornerRadius = 8
    } else text(header, dayCaption(day.date, today, index), 12, ink, 'bold')
    header.addSpacer(3)
    text(header, weekday(day.date).replace('星期', '周'), 9.5, muted)
    const hidden = day.daily ? Math.max(0, day.daily.eventCount + day.daily.taskCount - day.limit) : 0
    if (hidden) {
      header.addSpacer()
      text(header, '+' + hidden, 9, muted)
    }
    section.addSpacer(dateGap)
    const visible = day.items.slice(0, day.limit)
    for (const [i, item] of visible.entries()) {
      if (i) section.addSpacer(blockGap)
      agendaBlock(section, item, day.date, feed.zone)
    }
    if (!visible.length) {
      section.addSpacer(7)
      text(section, emptyAgenda(day.daily), 11.5, muted).lineLimit = 2
    }
    if (!index) {
      pair.addSpacer(8)
      const separator = column(pair)
      separator.size = new Size(0.5, columnHeight)
      separator.backgroundColor = rule
      pair.addSpacer(8)
    }
  }
  pair.addSpacer()
  widget.addSpacer(tight ? 4 : 6)
  ruleLine(widget)
  widget.addSpacer(tight ? 4 : 6)
  text(widget, '随后三天', 11, muted, 'medium')
  widget.addSpacer(4)
  for (const [index, day] of days.slice(2).entries()) {
    const section = row(widget)
    if (day.daily || webOrigin) section.url = detailURL(day.date)
    const visible = day.items.slice(0, 2)
    const overflow = day.daily ? overflowLabel(day.daily, day.items, visible.length) : ''
    section.size = new Size(0, visible.length > 1 ? 28 : overflow ? 24 : 20)
    const badge = column(section)
    badge.size = new Size(43, 0)
    text(badge, Number(day.date.slice(8)) + ' ' + weekday(day.date).replace('星期', '周'), 10.5, muted, 'medium')
    if (overflow) text(badge, overflow, 9, muted)
    section.addSpacer(7)
    const pane = column(section)
    for (const [i, item] of visible.entries()) {
      if (i) pane.addSpacer(1)
      agendaLine(pane, item, day.date, feed.zone, 13.5, true)
    }
    if (!visible.length) text(pane, emptyAgenda(day.daily), 11, muted)
    if (index < 2) { widget.addSpacer(tight ? 1 : 2); ruleLine(widget); widget.addSpacer(tight ? 1 : 2) }
  }
}
function agenda(feed, param) {
  const today = localDay(now, feed.zone), selected = selectedDate(param, today)
  currentDateRange = small ? null : shortDate(selected) + '—' + shortDate(shift(selected, 4))
  if (webOrigin) widget.url = detailURL(selected)
  const groups = groupsFor(feed)
  const group = groups.find(g => g.day === selected)
  if (!group) {
    dateline(widget, selected, true)
    widget.addSpacer(7)
    text(widget, selected === today ? '等待今天的摘要'
      : groups.length === 1 ? '在 Mac 启用七日同步以查看此日期'
      : '此日期超出当前七日摘要', 12, muted).lineLimit = 3
    return
  }
  if (portrait) return portraitAgenda(feed, groups, selected, today)
  if (wide) return wideAgenda(feed, groups, selected, today)
  if (large) return largeAgenda(feed, groups, selected, today)
  if (small) {
    const heading = row(widget)
    heading.size = new Size(0, 26)
    text(heading, Number(selected.slice(8)), 22, green, 'bold')
    heading.addSpacer(6)
    const caption = column(heading)
    text(caption, dayCaption(selected, today), 11.5, ink, 'bold')
    text(caption, Number(selected.slice(5, 7)) + '/' + Number(selected.slice(8)) + ' ' + weekday(selected).replace('星期', '周'), 9, muted)
    widget.addSpacer(6)
    const list = agendaOrder(entries(group, today, feed.zone, now, false))
    const visible = list.slice(0, canvas.height < 155 ? 1 : 2)
    for (const [index, item] of visible.entries()) {
      if (index) widget.addSpacer(5)
      agendaBlock(widget, item, selected, feed.zone)
    }
    if (!visible.length) {
      widget.addSpacer(4)
      text(widget, emptyAgenda(group), 12, muted).lineLimit = 2
    }
    const overflow = overflowLabel(group, list, visible.length)
    if (overflow) { widget.addSpacer(4); text(widget, overflow, 9.5, muted) }
    return
  }
  for (let offset = 0; offset < 5; offset++) {
    const date = shift(selected, offset), daily = groups.find(g => g.day === date)
    const strip = row(widget)
    strip.size = new Size(0, canvas.height < 150 ? 16 : canvas.height < 155 ? 17 : 18)
    if (daily || webOrigin) strip.url = detailURL(date)
    const focused = date === today || date === shift(today, 1)
    const badge = row(strip)
    badge.size = new Size(43, 0)
    text(badge, date === today ? '今天' : date === shift(today, 1) ? '明天'
      : Number(date.slice(8)) + ' ' + weekday(date).replace('星期', '周'), 10,
      date === today ? green : focused ? ink : muted, focused ? 'bold' : 'regular')
    strip.addSpacer(5)
    const pane = column(strip)
    const items = daily ? agendaOrder(entries(daily, today, feed.zone, now, false)) : []
    if (items.length) agendaLine(pane, items[0], date, feed.zone, canvas.height < 150 ? 16 : canvas.height < 155 ? 17 : 18, true)
    else text(pane, emptyAgenda(daily), 11, muted)
    const overflow = daily ? overflowLabel(daily, items, Math.min(1, items.length)) : ''
    if (overflow) {
      strip.addSpacer(4)
      text(strip, overflow, 9, muted)
    }
  }
}
function deadlineCard(parent, task, zone) {
  const end = Date.parse(task.dueAt),
    start = Date.parse(task.startAt),
    remaining = end - now
  const day = localDay(task.dueAt, zone),
    hours = Math.floor(Math.abs(remaining) / 3600000)
  const duration = [
    hours >= 24 ? Math.floor(hours / 24) + '天' : '',
    hours % 24 ? (hours % 24) + '小时' : '',
  ].filter(Boolean).join(' ') || '不足1小时'
  const fraction =
    end > start
      ? Math.max(
          0,
          Math.min(100, Math.round((remaining * 100) / (end - start))),
        )
      : remaining > 0
        ? 100
        : 0
  const countdownColor = remaining < 0 ? danger : ink
  const title = text(parent, task.title, portrait ? 17 : large ? 14 : small ? 13.5 : 13, ink, 'bold')
  title.lineLimit = large || (medium && canvas.height < 155) ? 1 : 2
  parent.addSpacer(wide ? 1 : 3)
  text(
    parent,
    remaining === 0 ? '到期' : (remaining < 0 ? '逾期 ' : '剩余 ') + duration,
    portrait ? 18 : small ? 15 : medium ? 14 : 13.5,
    countdownColor,
    'medium',
  )
  parent.addSpacer(wide ? 1 : 2)
  text(parent, monthDay(day) + ' ' + clock(task.dueAt, zone) + ' 截止',
    small ? 9.5 : 10, muted)
  parent.addSpacer(wide ? 3 : 5)
  const ctx = new DrawContext(),
    width = small ? Math.min(131, canvas.width - 24) : medium ? 145 : wide ? 220 : portrait ? Math.min(280, canvas.width - 28) : 220
  ctx.size = new Size(width, 3)
  ctx.opaque = false
  ctx.respectScreenScale = true
  ctx.setFillColor(rule)
  ctx.fillRect(new Rect(0, 0, width, 3))
  if (fraction) {
    ctx.setFillColor(green)
    ctx.fillRect(new Rect(0, 0, Math.round((width * fraction) / 100), 3))
  }
  const bar = parent.addImage(ctx.getImage())
  bar.imageSize = new Size(width, 3)
  bar.leftAlignImage()
  parent.addSpacer(wide ? 1 : 3)
  const progress = row(parent)
  text(progress, '时间剩余 ' + fraction + '%', 9.5, muted)
  progress.addSpacer()
  text(progress, '完成 ' + task.progress + '%', 9.5, muted)
}
function deadlines(feed) {
  if (webOrigin) widget.url = detailURL(localDay(now, feed.zone), 'deadline')
  if (large || !feed.deadlines.length) {
    const heading = row(widget)
    text(heading, '近期截止', small ? 12 : 15, ink, 'bold')
    if (feed.deadlines.length) {
      heading.addSpacer()
      text(heading, (feed.deadlineCount ?? feed.deadlines.length) + ' 项', 10, muted)
    }
    widget.addSpacer(small ? 5 : 7)
  }
  if (!feed.deadlines.length) {
    text(widget, '暂无截止任务', 13, muted)
    widget.addSpacer(4)
    text(widget, '为任务设置截止时间后显示', 10, muted).lineLimit = small ? 2 : 1
    return
  }
  if (medium) {
    const content = row(widget),
      day = localDay(feed.deadlines[0].dueAt, feed.zone)
    const dates = new Set(
      feed.deadlines.map((t) => localDay(t.dueAt, feed.zone)),
    )
    monthGrid(content, day, dates, dates, 'deadline')
    content.addSpacer(12)
    const right = column(content)
    right.url = detailURL(day, 'deadline')
    text(right, '近期截止', 11, muted, 'medium')
    right.addSpacer(4)
    deadlineCard(right, feed.deadlines[0], feed.zone)
  } else {
    const available = feed.deadlines.slice(0, portrait ? 5 : wide ? 6 : large ? 3 : 1)
    let pair
    for (const [i, task] of available.entries()) {
      if (i && !wide) {
        widget.addSpacer(portrait ? 6 : canvas.height < 345 ? 4 : 6)
        ruleLine(widget)
        widget.addSpacer(portrait ? 6 : canvas.height < 345 ? 4 : 7)
        if (portrait) widget.addSpacer()
      }
      if (wide && i % 2 === 0) {
        if (i) widget.addSpacer(8)
        pair = row(widget)
        pair.topAlignContent()
      }
      if (wide && i % 2) pair.addSpacer(24)
      const card = column(wide ? pair : widget)
      const url = detailURL(localDay(task.dueAt, feed.zone), 'deadline')
      if (small) widget.url = url
      else card.url = url
      deadlineCard(card, task, feed.zone)
    }
    const hidden = Math.max(0, (feed.deadlineCount ?? feed.deadlines.length) - available.length)
    if (hidden && (portrait || wide)) { widget.addSpacer(6); text(widget, '+' + hidden + ' 项 · 点按查看', 10, muted) }
  }
}
async function showDate(feed, query, syncStatus) {
  const date = selectedDate(query.date, localDay(now, feed.zone))
  const table = new UITable()
  table.showSeparators = true
  function add(title, subtitle, header = false) {
    const row = new UITableRow()
    row.isHeader = header
    row.height = header ? 66 : 56
    const cell = row.addText(title, subtitle)
    cell.titleColor = ink
    cell.subtitleColor = muted
    row.backgroundColor = paper
    table.addRow(row)
  }
  add(date + ' · ' + weekday(date), syncStatus + ' · ' + feed.zone, true)
  if (query.view === 'deadline') {
    const matches = feed.deadlines.filter(
      (t) => localDay(t.dueAt, feed.zone) === date,
    )
    for (const t of matches)
      add(
        t.title,
        clock(t.dueAt, feed.zone) + ' 截止 · 完成 ' + t.progress + '%',
      )
    if (!matches.length) add('此日期没有已同步的截止项', '')
  } else {
    const group = groupsFor(feed).find((g) => g.day === date)
    if (!group) add('此日期未包含在当前摘要中', '请检查 Mac 同步范围')
    else {
      const items = entries(
        group,
        localDay(now, feed.zone),
        feed.zone,
        now,
        false,
      )
      for (const item of items)
        add(
          item.fullTitle || item.title,
          item.when +
            (item.end
              ? '–' +
                (localDay(item.end, feed.zone) !== date
                  ? monthDay(localDay(item.end, feed.zone)) + ' '
                  : '') +
                clock(item.end, feed.zone)
              : '') +
            (item.detail !== item.when ? ' · ' + item.detail : ''),
        )
      if (!items.length)
        add(group.eventCount ? '当天日程已结束' : '暂无当日事项', '')
      if (items.length < group.eventCount + group.taskCount)
        add(
          '共 ' + (group.eventCount + group.taskCount) + ' 项',
          '当前摘要显示 ' + items.length + ' 项',
        )
    }
  }
  await table.present(false)
}
function parseFeed(raw) {
  // readString may return null even after the file reports downloaded.
  // JSON.parse(null) also returns null; reject it before any property access.
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1024 * 1024)
    throw Error('iCloud 摘要暂时不可读')
  const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
  const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'T12:00:00Z')) && shift(value, 0) === value
  const count = value => Number.isInteger(value) && value >= 0
  const task = value => object(value) && typeof value.title === 'string' &&
    Object.hasOwn(statuses, value.status) && (value.at == null || stamp(value.at))
  const event = value => object(value) && typeof value.title === 'string' &&
    stamp(value.startAt) && stamp(value.endAt) && Date.parse(value.endAt) > Date.parse(value.startAt)
  const group = value => object(value) && date(value.day) &&
    count(value.taskCount) && count(value.eventCount) &&
    Array.isArray(value.tasks) && value.tasks.every(task) &&
    Array.isArray(value.events) && value.events.every(event)
  const feed = JSON.parse(raw)
  if (!group(feed) || feed.schema !== 1 || !stamp(feed.at) || typeof feed.zone !== 'string' ||
      (typeof dayfoldProducer === 'string' && feed.producer !== dayfoldProducer) ||
      (feed.revision !== undefined && (!Number.isSafeInteger(feed.revision) || feed.revision < 0)) ||
      ((feed.sourceId !== undefined || feed.syncGeneration !== undefined) &&
        (typeof feed.producer !== 'string' || !feed.producer ||
          typeof feed.sourceId !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(feed.sourceId) ||
          !Number.isSafeInteger(feed.syncGeneration) || feed.syncGeneration < 0)) ||
      !Array.isArray(feed.deadlines) ||
      (feed.deadlineCount !== undefined && (!count(feed.deadlineCount) || feed.deadlineCount < feed.deadlines.length)) ||
      !feed.deadlines.every(value => object(value) &&
        typeof value.title === 'string' && stamp(value.dueAt) && stamp(value.startAt) &&
        Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 100) ||
      (feed.days !== undefined && (!Array.isArray(feed.days) || !feed.days.length ||
        feed.days.length > 7 || !feed.days.every(group))))
    throw Error('小组件摘要尚未同步完整')
  // Invalid timestamps or time zones must not replace a usable local copy.
  localDay(feed.at, feed.zone)
  return feed
}
function olderThanCache(feed, cached) {
  const ordered = value => typeof value.sourceId === 'string' && Number.isSafeInteger(value.syncGeneration)
  // Once upgraded, an old unversioned cloud replica cannot undo source or
  // scope changes. Pure legacy summaries remain readable on a first run.
  if (ordered(cached) && !ordered(feed)) return true
  if (ordered(feed) && !ordered(cached)) return false
  if (feed.producer !== cached.producer) return false
  if (ordered(feed) && ordered(cached)) {
    if (feed.syncGeneration < cached.syncGeneration) return true
    if (feed.sourceId !== cached.sourceId)
      return feed.syncGeneration <= cached.syncGeneration
  }
  if (Number.isSafeInteger(cached.revision)) {
    if (!Number.isSafeInteger(feed.revision) || feed.revision < cached.revision) return true
    if (feed.revision > cached.revision) return false
  }
  // Newer control publications may retain the same business revision/date
  // while withdrawing the week or editor link. Their whole replacement wins.
  if (ordered(feed) && (!ordered(cached) || feed.syncGeneration > cached.syncGeneration)) return false
  return Date.parse(feed.at) < Date.parse(cached.at)
}
async function loadFeed() {
  const fm = FileManager.iCloud()
  const path = fm.joinPath(fm.documentsDirectory(), 'dayfold-widget-v1.json')
  let local, cachePath
  try {
    local = FileManager.local()
    cachePath = local.joinPath(local.libraryDirectory(), 'dayfold-widget-v1-last-good.json')
  } catch { /* Local storage is optional; a valid iCloud read still works. */ }
  const forgetCache = () => {
    try { if (cachePath && local.fileExists(cachePath)) local.remove(cachePath) } catch {}
  }
  // A removed source may mean the user disabled synchronization. Do not revive it.
  if (!fm.fileExists(path)) {
    forgetCache()
    throw Error('等待 Mac 开启小组件同步')
  }
  let offline = false
  try {
    try { await fm.downloadFileFromiCloud(path) } catch { offline = true }
    if (!fm.isFileDownloaded(path)) throw Error('iCloud 暂未下载摘要')
    const feed = parseFeed(fm.readString(path))
    let cachedFeed
    try {
      if (cachePath && local.fileExists(cachePath)) cachedFeed = parseFeed(local.readString(cachePath))
    } catch { /* A corrupt cache cannot block a valid cloud summary. */ }
    if (cachedFeed && olderThanCache(feed, cachedFeed))
      return { feed: cachedFeed, offline: true, cached: true }
    try {
      const raw = JSON.stringify(feed)
      if (cachePath && (!local.fileExists(cachePath) || local.readString(cachePath) !== raw))
        local.writeString(cachePath, raw)
    } catch {
      // Do not revive an older scope or editor link if its replacement failed.
      // Cache failure must not hide successfully read cloud data.
      forgetCache()
    }
    return { feed, offline, cached: false }
  } catch {
    // Only complete, validated summaries can be used as a fallback. New valid
    // summaries replace the whole cache, including a reduced sync scope.
    if (!fm.fileExists(path)) {
      forgetCache()
      throw Error('等待 Mac 开启小组件同步')
    }
    try {
      if (cachePath && local.fileExists(cachePath))
        return { feed: parseFeed(local.readString(cachePath)), offline: true, cached: true }
    } catch {}
    throw Error('iCloud 暂时未读到日程，请打开 Scriptable 运行一次「时序日程」')
  }
}
let showedDetail = false
try {
  const param = String(args.widgetParameter || args.queryParameters?.widgetParameter || 'today').trim().toLowerCase()
  currentParameter = param
  const { feed, offline, cached } = await loadFeed()
  // The bridge supplies a credential-free HTTPS origin. Reject unsafe edited summaries.
  if (typeof feed.editorURL === 'string' &&
      /^https:\/\/(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?$/i.test(feed.editorURL))
    webOrigin = feed.editorURL
  const old = now - Date.parse(feed.at) > 45 * 60000
  const updated =
    (localDay(feed.at, feed.zone) === localDay(now, feed.zone) ? '' : localDay(feed.at, feed.zone).slice(5) + ' ') + clock(feed.at, feed.zone)
  const syncStatus =
    (cached ? '缓存 · ' : offline ? '离线 · ' : old ? '待同步 · ' : '更新 ') + updated
  const query = args.queryParameters
  if (
    !config.runsInWidget &&
    query?.date &&
    ['day', 'deadline'].includes(query.view)
  ) {
    await showDate(feed, query, syncStatus)
    showedDetail = true
  } else {
    if (!homeFamilies.includes(family)) {
      text(widget, '此组件尺寸暂不支持', 16, ink, 'semibold')
      widget.addSpacer(8)
      text(widget, '请选用小、中、大或超大主屏组件', 12, muted).lineLimit = 3
      if (webOrigin) widget.url = detailURL(localDay(now, feed.zone), param === 'deadline' ? 'deadline' : 'day')
    } else if (param === 'deadline') deadlines(feed)
    else agenda(feed, param)
    widget.addSpacer(4)
    widget.addSpacer()
    syncFooter(syncStatus)
  }
} catch (error) {
  text(widget, '等待数据', 16, ink, 'bold')
  widget.addSpacer(5)
  text(
    widget,
    error.message || '检查 iCloud 云盘与日程助手',
    12,
    muted,
  ).lineLimit = 3
  widget.addSpacer()
  syncFooter('等待同步')
}
// This is the earliest requested refresh, not a background timer. iOS decides
// when to run the widget; successful API writes already export on the Mac.
widget.refreshAfterDate = new Date(now + 5 * 60000)
Script.setWidget(widget)
if (!config.runsInWidget && !showedDetail) {
  if (small) await widget.presentSmall()
  else if (portrait) await widget.presentExtraLargePortrait()
  else if (wide) await widget.presentExtraLarge()
  else if (large) await widget.presentLarge()
  else await widget.presentMedium()
}
Script.complete()
