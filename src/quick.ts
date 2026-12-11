import { Temporal } from '@js-temporal/polyfill'
import { addDay, dayOf, pad, toISO, weekStart, type Editor } from './model'

const digit: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}
function number(text: string) {
  if (/^\d+$/.test(text)) return Number(text)
  if (/^[一二两三四五六七八九]?十[一二三四五六七八九]?$/.test(text)) {
    const [ten, one] = text.split('十')
    return (digit[ten] ?? 1) * 10 + (digit[one] ?? 0)
  }
  if (text in digit) return digit[text]
  throw Error('请用阿拉伯数字或一至九十九的中文数字表达时间。')
}
const num = '[零一二两三四五六七八九十\\d]+'
const clockPattern =
  '(凌晨|早上|上午|中午|下午|晚上)?\\s*(' +
  num +
  ')(?:[:：](\\d{2})|[点时](半|' +
  num +
  '分)?)'

function clock(m: RegExpMatchArray, inherited = '') {
  const period = m[1] || inherited
  let hour = number(m[2])
  if (['下午', '晚上'].includes(period) && hour < 12) hour += 12
  if (period === '中午' && hour < 8) hour += 12
  if (period === '凌晨' && hour === 12) hour = 0
  const minute = m[3]
    ? Number(m[3])
    : m[4] === '半'
      ? 30
      : m[4]
        ? number(m[4].slice(0, -1))
        : 0
  if (hour > 23 || minute > 59)
    throw Error('时间超出有效范围，请使用 00:00 至 23:59。')
  return pad(hour) + ':' + pad(minute)
}
function resolveDay(expression: string, today: string) {
  if (expression.includes('周')) {
    const offset = '一二三四五六日天'.indexOf(expression.slice(-1))
    const day = addDay(
      weekStart(today),
      (expression.startsWith('下') ? 7 : 0) + Math.min(offset, 6),
    )
    return expression.startsWith('周') && day < today ? addDay(day, 7) : day
  }
  if (['今天', '明天', '后天'].includes(expression))
    return addDay(today, { 今天: 0, 明天: 1, 后天: 2 }[expression] || 0)
  const chinese = expression.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]$/)
  const iso = chinese
    ? (chinese[1] || today.slice(0, 4)) +
      '-' +
      pad(+chinese[2]) +
      '-' +
      pad(+chinese[3])
    : expression
  try {
    return Temporal.PlainDate.from(iso).toString()
  } catch {
    throw Error('请输入有效的日期。')
  }
}
function clean(title: string) {
  return title
    .replace(/^[，,。；;：:\s]+|[，,。；;：:\s]+$/g, '')
    .replace(
      /^(?:截止(?:时间)?(?:为|是)?|从现在起|从当前时间起)\s*[:：]?\s*|\s*[，,；;]?\s*(?:截止(?:时间)?(?:为|是)?)$/,
      ' ',
    )
    .replace(/^\s*(?:之前|以前|前|安排)?/, '')
    .replace(/\s(?:之前|前)$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}
export const suggestsLinkedTask = (title: string) =>
  /整理|制作|完成|编写|撰写|准备|开发|设计|研究|复习|备课|工作时段|做任务|处理/.test(
    title,
  )
export function interpret(
  text: string,
  zone: string,
  now = new Date(),
): Editor {
  let title = text
    .trim()
    .replace(
      /^(?:帮我|我要|请)?(?:添加(?:一个)?任务[：:]?|新增(?:一个)?任务[：:]?|帮我|我要|请)/,
      '',
    )
    .trim()
  const today = dayOf(now, zone)
  const duration = title.match(
    new RegExp(
      '(?:预计(?:需要)?|需要|用时|持续|安排)?(' + num + ')(?:个)?(小时|分钟)',
    ),
  )
  const mins = duration
    ? number(duration[1]) * (duration[2] === '小时' ? 60 : 1)
    : null
  if (duration) title = title.replace(duration[0], '')
  const relative = title.match(
    new RegExp(
      '(?:从(?:当前时间|现在)起\\s*(' +
        num +
        ')天(?:之?内|后)?|(?:在)?(' +
        num +
        ')天(?:之)?内)',
    ),
  )
  const date = title.match(
    /今天|明天|后天|(?:下|本|这)?周[一二三四五六日天]|\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/,
  )
  const day = date ? resolveDay(date[0], today) : today
  let stripped = title
  if (relative) stripped = stripped.replace(relative[0], '')
  if (date)
    stripped = stripped.replace(
      date[0] + (stripped.includes(date[0] + 'T') ? 'T' : ''),
      '',
    )
  const time = stripped.match(new RegExp(clockPattern))
  if (
    relative ||
    (!!date &&
      (/截止|最晚/.test(title) ||
        (!!time &&
          /^\s*(?:之|以)?前/.test(
            stripped.slice((time.index ?? 0) + time[0].length),
          ))))
  ) {
    let due: string
    if (date) due = toISO(day + 'T' + (time ? clock(time) : '23:59'), zone)!
    else {
      const days = number(relative![1] || relative![2])
      const target = Temporal.Instant.fromEpochMilliseconds(now.getTime())
        .toZonedDateTimeISO(zone)
        .add({ days })
      due = time
        ? toISO(target.toPlainDate().toString() + 'T' + clock(time), zone)!
        : new Date(target.epochMilliseconds).toISOString()
    }
    return {
      kind: 'task',
      value: {
        title: clean(time ? stripped.replace(time[0], '') : stripped) || text,
        dueAt: due,
        ...(relative && !(date && Date.parse(due) < now.getTime())
          ? { startAt: now.toISOString() }
          : {}),
        estimateMinutes: mins,
      },
      note: '已识别任务期限，请核对后保存。',
    }
  }
  if (time) {
    if (!date)
      return {
        kind: 'event',
        value: { title: text },
        linkNewTask: suggestsLinkedTask(text),
        note: '请补充日程日期并核对时间。',
      }
    const start = toISO(day + 'T' + clock(time), zone)!
    const rest = stripped.slice((time.index ?? 0) + time[0].length)
    const range = rest.match(
      new RegExp('^\\s*(?:到|至|[-–—~～])\\s*' + clockPattern),
    )
    let end = new Date(Date.parse(start) + (mins || 60) * 60000).toISOString()
    if (range) {
      const endWall = clock(range, time[1])
      end = toISO(day + 'T' + endWall, zone)!
      if (end <= start) end = toISO(addDay(day, 1) + 'T' + endWall, zone)!
    }
    const name =
      clean(stripped.replace(time[0] + (range?.[0] || ''), '')) || text
    return {
      kind: 'event',
      value: { title: name, startAt: start, endAt: end },
      linkNewTask: suggestsLinkedTask(name),
      note:
        mins || range
          ? '已识别日程时间，请核对任务关联后保存。'
          : '请核对开始时间，默认预留 1 小时。',
    }
  }
  if (date)
    return {
      kind: 'task',
      value: {
        title: clean(stripped) || text,
        dueAt: toISO(day + 'T23:59', zone),
        estimateMinutes: mins,
      },
      note: '已将日期填为截止日，可在保存前调整。',
    }
  return {
    kind: 'task',
    value: { title: clean(title) || text, estimateMinutes: mins },
    note: '核对任务后保存，可补充截止时间。',
  }
}
