import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'

const sourceDate = z.string().trim().min(1).max(100).optional()
const expressions = z.array(z.string().trim().min(1).max(100)).max(20).optional()
const clock = z.string().trim().min(1).max(100).optional()
export const captureInputSchema = z.strictObject({
  intent: z.enum(['create_event', 'create_task', 'create_reminder', 'update_event']),
  source: z.strictObject({
    messageAt: sourceDate,
    userProvidedAt: sourceDate,
    capturedAt: sourceDate,
    messageDateLabel: z.enum(['今天', '昨天', '前天']).optional(),
    receivedDayConfirmed: z.boolean().optional(),
  }).optional(),
  candidates: z.array(z.strictObject({
    title: z.string().trim().min(1).max(240),
    dateExpressions: expressions,
    startTime: clock,
    endTime: clock,
    durationMinutes: z.number().int().min(1).max(525600).optional(),
    dueDateExpressions: expressions,
    dueTime: clock,
    // This describes the arrangement, never permission to write for the user.
    confirmation: z.enum(['confirmed', 'tentative', 'unknown']).optional(),
    updateReference: z.string().trim().min(1).max(240).optional(),
  })).min(1).max(20),
})

const invalid = () => Object.assign(new Error('截图候选格式无效，请仅提供结构化事项与时间证据。'),
  { status: 400, code: 'INVALID_CAPTURE' })
const iso = value => new Date(value.epochMilliseconds).toISOString()
const dateOnly = value => /^\d{4}-\d{2}-\d{2}$/.test(value)

function absolute(value, timezone) {
  if (dateOnly(value)) {
    const date = Temporal.PlainDate.from(value)
    return { at: date.toString(), localDate: date.toString() }
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))
    throw invalid()
  const instant = Temporal.Instant.from(value)
  return { at: iso(instant), localDate: instant.toZonedDateTimeISO(timezone).toPlainDate().toString() }
}

function timeBasis(source, timezone, receivedAt, ask) {
  const evidence = [], reasons = []
  const read = (key, kind) => {
    if (!source[key]) return null
    try {
      const value = { kind, ...absolute(source[key], timezone) }
      evidence.push(value)
      return value
    } catch {
      ask(null, 'source.' + key, '请确认原消息或截图的完整日期；时间点需要包含 UTC 偏移。')
      return null
    }
  }
  const message = read('messageAt', 'message_at')
  const provided = read('userProvidedAt', 'user_provided_at')
  const captured = read('capturedAt', 'captured_at')
  let labelled = null, received = null
  if (source.messageDateLabel && captured) {
    const days = { 今天: 0, 昨天: -1, 前天: -2 }[source.messageDateLabel]
    labelled = { kind: 'capture_label', at: null,
      localDate: Temporal.PlainDate.from(captured.localDate).add({ days }).toString(),
      label: source.messageDateLabel, capturedAt: captured.at }
    evidence.push(labelled)
  } else if (source.messageDateLabel) reasons.push('message_label_requires_captured_at')
  if (source.receivedDayConfirmed === true) {
    if (source.messageDateLabel && !captured && !message && !provided) {
      ask(null, 'source', '图中有相对消息日期标签，请先确认截图当天或原消息的完整日期。')
    } else {
      received = { kind: 'received_day', ...absolute(receivedAt, timezone) }
      evidence.push(received)
    }
  } else reasons.push('receipt_time_is_not_message_time')
  const candidates = [message, provided, labelled, received].filter(Boolean)
  const dates = new Set(candidates.map(value => value.localDate))
  const preciseConflict = message && provided && !dateOnly(message.at) && !dateOnly(provided.at) &&
    message.at !== provided.at
  if (dates.size > 1 || preciseConflict) {
    ask(null, 'source', '时间证据不一致，请确认原消息的准确日期和时间。')
    return { kind: 'conflicting', at: null, localDate: null, evidence, reasons: [...reasons, 'source_date_conflict'] }
  }
  const selected = candidates[0]
  return { kind: selected?.kind || 'unresolved', at: selected?.at ?? null,
    localDate: selected?.localDate ?? null, evidence, reasons }
}

function resolveDate(value, basis, ask, index, field) {
  const text = value.replace(/\s/g, '')
  const full = /^(\d{4})(?:年|-|\/)(\d{1,2})(?:月|-|\/)(\d{1,2})(?:日|号)?$/.exec(text)
  if (full) {
    try {
      if (+full[1] < 1000) throw invalid()
      return Temporal.PlainDate.from({ year: +full[1], month: +full[2], day: +full[3] }, { overflow: 'reject' }).toString()
    }
    catch { ask(index, field, '这个日期不存在，请确认完整年月日。'); return null }
  }
  const offsets = { 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 昨天: -1, 前天: -2 }
  const week = /^(本|这|下)?(?:周|星期|礼拜)([一二三四五六日天])$/.exec(text)
  const monthDay = /^(\d{1,2})(?:月|-|\/)(\d{1,2})(?:日|号)?$/.exec(text)
  if (Object.hasOwn(offsets, text) || week || monthDay) {
    if (!basis.localDate) {
      ask(null, 'source', '原消息是哪一天发出的？若图中只有“昨天”等标签，还需要截图当天的日期。')
      return null
    }
    const base = Temporal.PlainDate.from(basis.localDate)
    if (Object.hasOwn(offsets, text)) return base.add({ days: offsets[text] }).toString()
    if (week) {
      if (!week[1]) {
        ask(index, field, '“周几”是本周还是下周？请确认具体日期。')
        return null
      }
      const weekday = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[week[2]]
      return base.add({ days: weekday - base.dayOfWeek + (week[1] === '下' ? 7 : 0) }).toString()
    }
    try {
      const date = Temporal.PlainDate.from({ year: base.year, month: +monthDay[1], day: +monthDay[2] }, { overflow: 'reject' })
      if (Temporal.PlainDate.compare(date, base) < 0) {
        ask(index, field, '这个月日缺少年份，可能涉及过去日期或跨年，请补充年份。')
        return null
      }
      return date.toString()
    } catch { ask(index, field, '这个月日不完整或不存在，请补充完整年月日。'); return null }
  }
  ask(index, field, '日期仍不明确，请提供完整年月日，或有原消息日期依据的明天／后天／本周／下周。')
  return null
}

function resolveClock(date, value, timezone, ask, index, field) {
  const match = /^(\d{2}):(\d{2})([+-]\d{2}:\d{2})?$/.exec(value)
  if (!match || +match[1] > 23 || +match[2] > 59) {
    ask(index, field, '请补充明确的 24 小时时间，例如 15:00。')
    return null
  }
  try {
    const day = Temporal.PlainDate.from(date)
    return Temporal.ZonedDateTime.from({ year: day.year, month: day.month, day: day.day,
      hour: +match[1], minute: +match[2], timeZone: timezone,
      ...(match[3] ? { offset: match[3] } : {}) }, { disambiguation: 'reject', offset: 'reject' })
  } catch {
    ask(index, field, '这个本地时间不存在、重复出现或偏移不匹配；请确认时间及 UTC 偏移，例如 01:30-04:00。')
    return null
  }
}

/** Resolve Agent-extracted data only. No images, network, persistence or writes. */
export function normalizeCapture(input, { timezone, receivedAt = new Date().toISOString() } = {}) {
  const parsed = captureInputSchema.safeParse(input)
  if (!parsed.success) throw invalid()
  let received
  try {
    if (typeof timezone !== 'string' || !timezone || /^[+-]/.test(timezone)) throw invalid()
    Temporal.Instant.from('2000-01-01T00:00:00Z').toZonedDateTimeISO(timezone)
    received = absolute(receivedAt instanceof Date ? receivedAt.toISOString() : receivedAt, timezone)
    if (dateOnly(received.at)) throw invalid()
  } catch { throw invalid() }
  const questions = [], reasons = []
  const ask = (candidate, field, question) => {
    if (questions.some(item => item.candidate === candidate && item.field === field)) return
    questions.push({ candidate, field, question })
  }
  const body = parsed.data
  const basis = timeBasis(body.source || {}, timezone, received.at, ask)
  reasons.push(...basis.reasons)
  const dates = (values, index, field, required = false) => {
    if (!values?.length) {
      if (required) ask(index, field, '这项安排的具体日期是哪一天？')
      return null
    }
    const resolved = values.map(value => resolveDate(value, basis, ask, index, field))
    const distinct = new Set(resolved.filter(Boolean))
    if (distinct.size > 1) {
      ask(index, field, '同一事项的日期证据不一致，请确认最终采用哪一天。')
      return null
    }
    return resolved.every(Boolean) ? resolved[0] : null
  }
  const candidates = body.candidates.map((candidate, index) => {
    const normalized = {}, candidateReasons = []
    const event = body.intent === 'create_event' || body.intent === 'update_event'
    if (candidate.confirmation !== 'confirmed')
      ask(index, 'confirmation', '这项安排是否已经确定？确认前先保留草稿。')
    const date = dates(candidate.dateExpressions, index, 'dateExpressions', event || body.intent === 'create_reminder')
    if (candidate.startTime && !candidate.dateExpressions?.length)
      ask(index, 'dateExpressions', '开始时间对应哪一天？')
    let start = null
    if (candidate.startTime && date) start = resolveClock(date, candidate.startTime, timezone, ask, index, 'startTime')
    else if (event || body.intent === 'create_reminder' || date)
      if (!candidate.startTime) ask(index, 'startTime', '这项安排具体从几点开始？')
    if (start) {
      if (body.intent === 'create_reminder') normalized.remindAt = iso(start)
      else normalized.startAt = iso(start)
      if (Temporal.Instant.compare(start.toInstant(), Temporal.Instant.from(received.at)) < 0)
        candidateReasons.push('past_time_preserved_without_rolling_forward')
    }
    if (event) {
      let end = start && candidate.durationMinutes ? start.add({ minutes: candidate.durationMinutes }) : null
      if (candidate.endTime && date) {
        const endDate = end ? end.toPlainDate().toString() : date
        const explicitEnd = resolveClock(endDate, candidate.endTime, timezone, ask, index, 'endTime')
        if (explicitEnd && start && Temporal.ZonedDateTime.compare(explicitEnd, start) <= 0)
          ask(index, 'endTime', '结束时间不晚于开始时间；若跨日，请补充明确时长。')
        else if (explicitEnd && end && Temporal.ZonedDateTime.compare(explicitEnd, end) !== 0)
          ask(index, 'endTime', '结束时间与给出的时长不一致，请确认其中一项。')
        else if (explicitEnd) end = explicitEnd
      }
      if (!candidate.endTime && !candidate.durationMinutes)
        ask(index, 'durationMinutes', '这项安排持续多久，或几点结束？')
      if (end && start && Temporal.ZonedDateTime.compare(end, start) > 0) normalized.endAt = iso(end)
      if (body.intent === 'update_event') candidateReasons.push('locate_original_event_id_and_version_before_update')
    } else if (body.intent === 'create_task' && candidate.durationMinutes) {
      normalized.estimateMinutes = candidate.durationMinutes
      candidateReasons.push('duration_is_work_estimate_not_a_scheduled_event')
    }
    if (!event && candidate.endTime)
      ask(index, 'endTime', '这个结束时间属于日程时段还是任务截止？请确认记录类型和对应字段。')
    const dueDate = dates(candidate.dueDateExpressions, index, 'dueDateExpressions')
    if (dueDate && !candidate.dueTime) ask(index, 'dueTime', '截止日的具体截止时间是几点？')
    if (candidate.dueTime && !candidate.dueDateExpressions?.length)
      ask(index, 'dueDateExpressions', '截止时间对应哪一天？')
    if (dueDate && candidate.dueTime) {
      const due = resolveClock(dueDate, candidate.dueTime, timezone, ask, index, 'dueTime')
      if (due) normalized.dueAt = iso(due)
    }
    if ((candidate.dueDateExpressions?.length || candidate.dueTime) && body.intent !== 'create_task')
      ask(index, 'intent', '这是日程／提醒，还是带截止时间的任务？请确认记录类型。')
    if (normalized.startAt && normalized.dueAt && normalized.dueAt < normalized.startAt)
      ask(index, 'dueTime', '截止时间早于任务开始时间，请确认日期和时间。')
    const status = questions.some(item => item.candidate === null || item.candidate === index)
      ? 'needs_clarification' : 'ready'
    if (status === 'needs_clarification') candidateReasons.push('clarification_required_before_standard_write')
    return { index, intent: body.intent, status, title: candidate.title, normalized, basis,
      reasons: candidateReasons, ...(candidate.updateReference ? { updateReference: candidate.updateReference } : {}) }
  })
  const status = questions.length ? 'needs_clarification' : 'ready'
  if (status === 'needs_clarification') reasons.push('no_write_until_clarified')
  return { status, timezone, basis, candidates, questions, reasons }
}
