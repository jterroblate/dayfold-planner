#!/usr/bin/env node
// Executes the shipping Scriptable source against synthetic data, then captures
// its stack tree in CSS. This is a layout simulation, never an iPhone screenshot.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { runScript, htmlFor } from './render-scriptable-preview.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const at = Date.parse('2026-12-10T10:00:00+08:00')
const today = '2026-12-10'
const date = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
const stamp = (offset, time) => date(offset) + 'T' + time + ':00+08:00'
const event = (offset, start, end, title, status = 'todo') => ({ title, startAt: stamp(offset, start), endAt: stamp(offset, end), status })
const tentative = (offset, title = '晚间口语模拟', range = '19:00–20:00') => ({
  title: title + '可约｜' + range + '（待确认）', status: 'todo', role: 'start', tentative: true, at: stamp(offset, '19:00'),
})
const group = (offset, events = [], tasks = []) => ({ day: date(offset), events, tasks, eventCount: events.length, taskCount: tasks.length })
export function widgetPreviewFeed(scenario = 'normal') {
  if (scenario === 'max-density') {
    const feed = widgetPreviewFeed('crowded'), future = widgetPreviewFeed('future-overflow')
    feed.days.splice(2, 5, ...future.days.slice(2))
    return feed
  }
  if (scenario === 'all-pending') {
    const feed = widgetPreviewFeed('max-density')
    for (const day of feed.days) day.events.forEach(item => { item.tentative = true })
    return feed
  }
  let days = [
    group(0, [event(0, '09:30', '10:30', '雅思阅读精讲'), event(0, '14:00', '15:00', '课程设计讨论'), event(0, '18:00', '19:00', 'PTE 口语训练')], [tentative(0)]),
    group(1, [event(1, '10:00', '11:00', 'PTE 阅读课程'), event(1, '19:00', '20:00', 'GRE 写作讨论')], [tentative(1, '补充答疑')]),
    group(2, [event(2, '09:00', '10:00', '英语阅读'), event(2, '13:00', '14:00', '口语讨论')]),
    group(3, [], [tentative(3, '模拟面试')]), group(4), group(5), group(6),
  ]
  if (scenario === 'crowded') {
    days[0] = group(0, [event(0, '09:30', '10:30', '正在进行的阅读课程'), ...['11:00', '13:00', '14:00', '15:00', '16:00'].map((time, i) => event(0, time, String(Number(time.slice(0, 2)) + 1).padStart(2, '0') + ':00', '今日课程安排 ' + (i + 1)))], [tentative(0), { title: '今日资料整理', status: 'in_progress', role: 'ongoing', at: null }])
    days[1] = group(1, ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00'].map((time, i) => event(1, time, String(Number(time.slice(0, 2)) + 1).padStart(2, '0') + ':00', '明日课程安排 ' + (i + 1))), [tentative(1)])
  }
  if (scenario === 'empty') days = Array.from({ length: 7 }, (_, i) => group(i))
  if (scenario === 'long-title') {
    days[0].events[0].title = '雅思阅读长难句精讲与课堂拓展练习材料逐项复核'
    days[0].events[1].title = 'Advanced Reading and Writing Workshop Discussion'
    days[1].tasks[0] = tentative(1, '口语模拟课后问题汇总及个性化反馈')
  }
  if (scenario === 'cross-day') {
    const overnight = { title: '跨日课程资料复核', startAt: stamp(-1, '23:30'), endAt: stamp(0, '11:00'), status: 'todo' }
    days[0].events.unshift(overnight); days[0].eventCount++
    const midnight = { title: '晚间答疑', startAt: stamp(0, '23:00'), endAt: stamp(1, '00:00'), status: 'todo' }
    days[0].events.push(midnight); days[0].eventCount++
  }
  if (scenario === 'ended') {
    days[0] = group(0, [event(0, '07:00', '08:00', '已结束的晨间课程'), event(0, '08:00', '09:00', '已完成的复核', 'completed'), event(0, '15:00', '16:00', '已取消的课程', 'cancelled')], [{ title: '仍需整理课程反馈', status: 'todo', role: 'started', at: null }])
  }
  if (scenario === 'future-overflow') {
    for (let offset = 2; offset < 7; offset++) {
      days[offset] = group(offset,
        ['08:00', '09:00', '10:00', '11:00'].map((time, i) => event(offset, time,
          String(Number(time.slice(0, 2)) + 1).padStart(2, '0') + ':00', '后续课程安排 ' + (i + 1))),
        [tentative(offset), { title: '复核后续课程材料', status: 'todo', role: 'started', at: null }])
      // Match the real bridge's future-day slice: counts include entries that
      // were intentionally not exported, so the widget must preserve overflow.
      days[offset].eventCount = 14
      days[offset].taskCount = 6
    }
  }
  if (['four-four', 'eight-one', 'one-eight', 'empty-today', 'empty-tomorrow',
    'two-three', 'three-two', 'empty-three', 'three-empty'].includes(scenario)) {
    const count = {
      'four-four': [4, 4], 'eight-one': [8, 1], 'one-eight': [1, 8],
      'empty-today': [0, 4], 'empty-tomorrow': [4, 0],
      'two-three': [2, 3], 'three-two': [3, 2],
      'empty-three': [0, 3], 'three-empty': [3, 0],
    }[scenario]
    for (const offset of [0, 1]) {
      const start = ['09:30', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00']
      days[offset] = group(offset, start.slice(0, count[offset]).map((time, i) => event(offset, time,
        String(Number(time.slice(0, 2)) + 1).padStart(2, '0') + time.slice(2),
        (offset ? '明日' : '今日') + '课程安排 ' + (i + 1))))
    }
  }
  if (scenario === 'long-status-title') {
    days[0] = group(0, [
      event(0, '09:30', '10:30', '正在进行的雅思阅读长难句精讲与课堂拓展练习'),
      event(0, '14:00', '15:00', '已经完成的课程材料逐项复核与补充说明', 'completed'),
    ], [
      { title: '尚未完成的资料整理及学生反馈事项归纳', status: 'todo', role: 'overdue', at: stamp(0, '08:00') },
      tentative(0, '等待确认的口语模拟及课后个性化反馈'),
    ])
    days[1] = group(1, [event(1, '10:00', '11:00', 'Advanced Reading and Writing Workshop Discussion')], [
      tentative(1, '补充课堂答疑及完整学习反馈整理'),
      { title: '已经完成的下一阶段课程材料准备', status: 'completed', role: 'start', at: stamp(1, '15:00') },
      { title: '已经取消的课程安排与后续调整事项', status: 'cancelled', role: 'start', at: stamp(1, '16:00') },
    ])
  }
  if (scenario === 'linked-pending') {
    days[0].events[1].tentative = true
    days[1].events[0].tentative = true
    days[2].events[0].tentative = true
  }
  if (scenario === 'pending-comparison') {
    days[0] = group(0, [event(0, '14:00', '15:00', '课程设计讨论')])
    days[1] = group(1, [{ ...event(1, '14:00', '15:00', '课程设计讨论'), tentative: true }])
  }
  const deadlines = [
    { title: '提交阅读课程讲义', startAt: stamp(-5, '08:00'), dueAt: stamp(0, '09:00'), progress: 70 },
    { title: '完成课程材料整理', startAt: stamp(-2, '08:00'), dueAt: stamp(2, '18:00'), progress: 45 },
    { title: '复核下一周教学安排', startAt: stamp(0, '08:00'), dueAt: stamp(4, '20:00'), progress: 20 },
  ]
  if (['long-title', 'long-status-title'].includes(scenario)) deadlines[0].title = '完成雅思阅读课程全套课堂讲义的整理与最终复核'
  if (scenario === 'crowded') for (let index = 3; index < 8; index++)
    deadlines.push({ title: '完成后续课程资料复核 ' + (index + 1), startAt: stamp(0, '08:00'), dueAt: stamp(index + 2, '18:00'), progress: 10 * index })
  return {
    schema: 1, zone: 'Asia/Shanghai', day: today,
    at: new Date(at - (scenario === 'legacy-stale-cache' ? 26 * 3600000 : scenario === 'cache' ? 90 * 60000 : 0)).toISOString(), revision: 24,
    editorURL: 'https://planner.example.com', ...days[0], days,
    deadlines: scenario === 'empty' ? [] : deadlines, deadlineCount: scenario === 'empty' ? 0 : deadlines.length,
  }
}

export async function measure(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#widget'), frame = root.getBoundingClientRect()
    const nodes = [...root.querySelectorAll('[data-node]')]
    const overflow = nodes.filter(node => {
      const box = node.getBoundingClientRect()
      return box.bottom > frame.bottom + 0.5 || box.right > frame.right + 0.5 || box.left < frame.left - 0.5 || box.top < frame.top - 0.5
    }).map(node => ({ id: Number(node.dataset.node), kind: node.dataset.kind, text: node.classList.contains('text') ? node.textContent : undefined }))
    const truncated = [...root.querySelectorAll('.text')].filter(node => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
      .map(node => ({ id: Number(node.dataset.node), text: node.textContent, width: node.clientWidth, height: node.clientHeight, pill: !!node.closest('[data-pill]') }))
    const natural = root.cloneNode(true)
    natural.removeAttribute('id')
    Object.assign(natural.style, { position: 'absolute', top: '0', left: '-10000px', width: frame.width + 'px', height: 'auto', overflow: 'visible' })
    // Remove only root slack. Keep nested spacers so measurement does not
    // silently change the content alignment inside the native stack tree.
    Array.from(natural.children).filter(node => node.hasAttribute('data-flex-spacer')).forEach(node => { node.style.flex = '0 0 0px'; node.style.height = '0px' })
    document.body.append(natural)
    const naturalHeight = natural.getBoundingClientRect().height
    natural.remove()
    const textPaint = [...root.querySelectorAll('.text')].map(node => {
      const style = getComputedStyle(node)
      const box = node.getBoundingClientRect()
      const rgba = value => (value.match(/[\d.]+/g) || []).map(Number)
      const luminance = color => color.map(value => {
        const x = value / 255
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
      }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
      let effectiveOpacity = 1, filters = [], background = null
      for (let parent = node; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent)
        effectiveOpacity *= Number(css.opacity)
        if (css.filter !== 'none') filters.push(css.filter)
        const color = rgba(css.backgroundColor)
        if (!background && (color.length === 3 || color[3] >= 0.999)) background = color.slice(0, 3)
      }
      let contrast = null
      if (background) {
        const foreground = rgba(style.color), opacity = effectiveOpacity * (foreground[3] ?? 1)
        const paint = foreground.slice(0, 3).map((value, index) => value * opacity + background[index] * (1 - opacity))
        const a = luminance(paint), b = luminance(background)
        contrast = Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100
      }
      return { id: Number(node.dataset.node), text: node.textContent, color: style.color,
        fontWeight: style.fontWeight, opacity: Number(style.opacity), effectiveOpacity, filters,
        background, contrast, url: node.closest('[data-url]')?.dataset.url || null,
        bounds: { x: box.x, y: box.y, width: box.width, height: box.height } }
    })
    return {
      width: frame.width, height: frame.height, naturalHeight: Math.round(naturalHeight * 100) / 100,
      verticalOverflow: Math.max(0, Math.round((naturalHeight - frame.height) * 100) / 100),
      overflow, truncated, timeTruncations: truncated.filter(node => /\d{2}:\d{2}/.test(node.text)),
      statusPillTruncations: truncated.filter(node => node.pill),
      textPaint, blurredTexts: textPaint.filter(node => node.filters.some(filter => /blur\(/.test(filter))),
    }
  })
}

async function captureStable(page, options = {}) {
  // A reused page resized from a short widget to a tall widget can leave stale
  // Chrome compositor tiles in its first PNG despite correct DOM geometry.
  // Each caller uses a fresh, already-sized context. Capture before adding the
  // temporary measurement clone, and reject unstable consecutive frames.
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.evaluate(() => document.fonts.ready)
  await settle()
  const first = await page.screenshot({ scale: 'css', animations: 'disabled', ...options })
  await settle()
  const second = await page.screenshot({ scale: 'css', animations: 'disabled', ...options })
  if (!first.equals(second)) throw Error('PNG capture is unstable; no verified image was published')
  return second
}

export async function focusAlignment(page, dates) {
  return page.evaluate(dates => {
    const root = document.querySelector('#widget')
    const sections = dates.map(date => [...root.querySelectorAll('.stack[data-url]')].find(node => {
      try { return new URL(node.dataset.url).searchParams.get('date') === date } catch { return false }
    }))
    const inspect = (section, index) => {
      if (!section) return null
      const texts = [...section.querySelectorAll('.text')]
      const numeral = texts.find(node => node.textContent === String(Number(dates[index].slice(8))))
      const firstTime = texts.find(node => /^\d{2}:\d{2}/.test(node.textContent))
      const box = node => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }
      return { date: dates[index], section: box(section), numeral: numeral ? box(numeral) : null,
        dateFontSize: numeral ? Number.parseFloat(getComputedStyle(numeral).fontSize) : null,
        firstTime: firstTime ? { text: firstTime.textContent, ...box(firstTime) } : null }
    }
    const sides = sections.map(inspect), delta = (a, b) => Math.round(Math.abs(a - b) * 100) / 100
    const valid = sides.every(side => side?.numeral)
    const sectionDelta = valid ? delta(sides[0].section.y, sides[1].section.y) : null
    const dateDelta = valid ? delta(sides[0].numeral.y, sides[1].numeral.y) : null
    const timeDelta = sides.every(side => side?.firstTime) ? delta(sides[0].firstTime.y, sides[1].firstTime.y) : null
    return { sides, sectionDelta, dateDelta, firstTimeDelta: timeDelta,
      passed: !!valid && sectionDelta <= 0.5 && dateDelta <= 0.5 &&
        sides[0].dateFontSize === sides[1].dateFontSize && (timeDelta === null || timeDelta <= 0.5) }
  }, dates)
}

export async function checkAlignmentModel(browser) {
  // Test explicit vertical alignment semantics. This probe does not assert
  // an undocumented native default or reproduce the user's physical device.
  const child = id => ({ id, kind: 'text', text: '日期', font: { size: 12, weight: 400 }, lineLimit: 1 })
  const tree = { id: 1, kind: 'widget', direction: 'column', children: [
    { id: 2, kind: 'stack', direction: 'row', alignment: 'start', children: ['start', 'center', 'end'].map((alignment, i) =>
      ({ id: 3 + i * 2, kind: 'stack', direction: 'column', alignment, size: { width: 40, height: 80 }, children: [child(4 + i * 2)] })) },
  ] }
  const context = await browser.newContext({ viewport: { width: 160, height: 120 }, offline: true })
  try {
    const page = await context.newPage()
    await page.setContent(htmlFor(tree, { width: 160, height: 120 }))
    return await page.evaluate(() => {
      const tops = [4, 6, 8].map(id => document.querySelector('[data-node="' + id + '"]').getBoundingClientRect().y)
      return { kind: 'explicit vertical alignment axis probe', tops, passed: tops[0] < tops[1] && tops[1] < tops[2],
        nativeDefaultAssumed: false, physicalDeviceReproduction: false }
    })
  } finally { await context.close() }
}

function displayTitles(feed) {
  const titles = new Set()
  for (const group of [feed, ...(feed.days || [])]) {
    for (const item of [...group.events, ...group.tasks]) {
      titles.add(item.title)
      if (item.tentative) titles.add(item.title.split('｜')[0].replace(/可约$/, ''))
    }
  }
  feed.deadlines.forEach(item => titles.add(item.title))
  return titles
}

async function captureImageBoard(browser, out, id, title, images, width, height, note) {
  const figures = images.map(image => '<figure><figcaption>' + escape(image.label) + '</figcaption><img src="data:image/png;base64,' + image.png.toString('base64') + '"></figure>').join('')
  const html = '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:20px;background:#e9edf2;color:#263241;font:12px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}h1{font-size:16px;margin:0 0 16px}.pair{display:flex;gap:20px;align-items:start}figure{margin:0;width:' + width + 'px}figcaption{margin:0 0 8px;font-size:11px}img{display:block;width:' + width + 'px;height:' + height + 'px;object-fit:contain}p{margin:14px 0 0;font-size:10px;max-width:' + (width * 2 + 20) + 'px;line-height:1.5}</style><h1>' + escape(title) + '</h1><div class="pair">' + figures + '</div><p>' + escape(note) + '</p>'
  const context = await browser.newContext({ viewport: { width: width * 2 + 60, height: height + 140 }, deviceScaleFactor: 2, offline: true })
  let png
  try {
    const page = await context.newPage()
    await page.setContent(html)
    await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
    png = await captureStable(page, { fullPage: true })
  } finally { await context.close() }
  await Promise.all([writeFile(join(out, id + '.png'), png), writeFile(join(out, id + '.html'), html)])
  return { id, width, height, comparisonSha256: createHash('sha256').update(png).digest('hex'), stableCaptureVerified: true }
}

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
export { measure as measureScriptablePreview, captureStable as captureStablePreview }
async function main() {
  if (process.argv.includes('--help')) {
    console.log('node scripts/preview-scriptable.mjs [--out DIR] [--reference PNG]\nSynthetic layout simulation only. No personal database, credentials, iCloud or network is used.')
    return
  }
  const args = process.argv.slice(2)
  const values = {}
  for (let i = 0; i < args.length; i += 2) {
    if (!['--out', '--reference'].includes(args[i]) || !args[i + 1] || values[args[i]])
      throw Error('Only unique --out DIR and --reference PNG options are accepted')
    values[args[i]] = args[i + 1]
  }
  const out = resolve(values['--out'] || join(root, 'docs/previews/widget-ui'))
  const reference = values['--reference'] ? await readFile(resolve(values['--reference'])) : null
  if (reference && !reference.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw Error('--reference must be a PNG image')
  await mkdir(out, { recursive: true })
  const source = await readFile(join(root, 'apple/scriptable/Dayfold.js'), 'utf8')
  const sourceSha256 = createHash('sha256').update(source).digest('hex')
  await writeFile(join(out, 'report.json'), JSON.stringify({ status: 'generating', sourceSha256, syntheticOnly: true }, null, 2))
  const cases = []
  for (const appearance of ['light', 'dark']) {
    for (const family of ['small', 'medium', 'large']) for (const param of ['today', 'deadline'])
      cases.push({ scenario: 'normal', family, param, appearance, width: family === 'small' ? 155 : 329, height: family === 'large' ? 345 : 155 })
    for (const scenario of ['crowded', 'empty', 'long-title', 'cross-day', 'ended', 'cache', 'error'])
      cases.push({ scenario, family: 'large', param: 'today', appearance, width: 329, height: 345 })
    for (const scenario of ['crowded', 'empty', 'long-title', 'cache', 'error'])
      cases.push({ scenario, family: 'large', param: 'deadline', appearance, width: 329, height: 345 })
    for (const param of ['today', 'deadline'])
      cases.push({ scenario: 'crowded', family: 'large', param, appearance, width: 364, height: 382 })
    for (const family of ['small', 'medium']) for (const param of ['today', 'deadline'])
      for (const scenario of ['long-title', 'empty', 'cache', 'error'])
        cases.push({ scenario, family, param, appearance, width: family === 'small' ? 155 : 329, height: 155 })
    for (const family of ['small', 'medium', 'large']) {
      const size = { width: family === 'small' ? 155 : 329, height: family === 'large' ? 345 : 155 }
      for (const param of ['tomorrow', '+2', '+6', '2026-12-13'])
        cases.push({ scenario: 'normal', family, param, appearance, ...size })
      for (const param of ['today', 'tomorrow'])
        cases.push({ scenario: 'range-one', family, param, appearance, ...size })
      for (const param of ['today', '+2'])
        cases.push({ scenario: 'future-overflow', family, param, appearance, ...size })
    }
    for (const [width, height] of [[329, 345], [364, 382]]) {
      if (width !== 329) cases.push({ scenario: 'normal', family: 'large', param: 'today', appearance, width, height })
      for (const scenario of ['four-four', 'eight-one', 'one-eight', 'empty-today', 'empty-tomorrow', 'long-status-title'])
        cases.push({ scenario, family: 'large', param: 'today', appearance, width, height })
    }
    for (const [width, height] of [[329, 345], [364, 382], [292, 311]])
      for (const scenario of ['two-three', 'three-two', 'empty-three', 'three-empty'])
        cases.push({ scenario, family: 'large', param: 'today', appearance, width, height })
    for (const [family, width, height] of [['medium', 292, 141], ['large', 292, 311], ['medium', 329, 155], ['large', 329, 345]])
      cases.push({ scenario: 'legacy-stale-cache', family, param: 'today', appearance, width, height, systemVersion: '16.7' })
    for (const [family, width, height] of [['small', 141, 141], ['medium', 292, 141], ['large', 292, 311]])
      for (const param of ['today', 'deadline']) for (const scenario of ['four-four', 'long-status-title'])
        cases.push({ scenario, family, param, appearance, width, height })
    for (const [family, width, height] of [['small', 141, 141], ['medium', 292, 141], ['large', 292, 311]])
      cases.push({ scenario: 'crowded', family, param: 'deadline', appearance, width, height })
    for (const scenario of ['four-four', 'long-status-title'])
      cases.push({ scenario, family: 'large', param: 'today', appearance, width: 321, height: 324 })
    for (const [width, height] of [[292, 311], [321, 324]]) for (const param of ['today', '+2'])
      cases.push({ scenario: 'future-overflow', family: 'large', param, appearance, width, height })
    for (const [family, width, height] of [['small', 155, 155], ['medium', 329, 155], ['large', 329, 345], ['large', 364, 382],
      ['small', 141, 141], ['medium', 292, 141], ['large', 292, 311]])
      cases.push({ scenario: 'linked-pending', family, param: 'today', appearance, width, height })
    for (const [width, height] of [[329, 345], [364, 382]])
      cases.push({ scenario: 'pending-comparison', family: 'large', param: 'today', appearance, width, height })
    // These are explicit simulation viewports, not inferred native widget frames.
    // The source receives only the documented family and Device.screenSize().
    const expanded = [
      ['extraLargePortrait', 329, 550, 375, 812],
      ['extraLargePortrait', 364, 590, 430, 932],
      ['extraLargePortrait', 338, 560, 393, 852],
      ['extraLargePortrait', 430, 700, 430, 932],
      ['extraLarge', 715, 342, 1024, 1366],
      ['extraLarge', 634, 300, 834, 1194],
    ]
    for (const [family, width, height, screenWidth, screenHeight] of expanded) {
      const profile = { family, width, height, screenSize: { width: screenWidth, height: screenHeight }, appearance }
      for (const scenario of ['normal', 'crowded', 'max-density', 'all-pending', 'empty', 'long-status-title', 'future-overflow', 'linked-pending', 'range-one', 'cache', 'error'])
        cases.push({ ...profile, scenario, param: 'today' })
      for (const scenario of ['normal', 'crowded', 'empty', 'long-title', 'cache', 'error'])
        cases.push({ ...profile, scenario, param: 'deadline' })
      for (const param of ['tomorrow', '+2', '+6']) cases.push({ ...profile, scenario: 'normal', param })
      for (const scenario of ['cross-day', 'ended']) cases.push({ ...profile, scenario, param: 'today' })
    }
  }
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  const reports = []
  const comparisons = []
  const familyDiagnostics = []
  let alignmentModelCheck
  try {
    alignmentModelCheck = await checkAlignmentModel(browser)
    for (const settings of cases) {
      const id = [settings.param, settings.family, settings.appearance, settings.scenario, settings.width + 'x' + settings.height].join('-')
      const feed = widgetPreviewFeed(settings.scenario)
      if (settings.scenario === 'range-one') delete feed.days
      const tree = await runScript(source, feed, { ...settings,
        feedMode: settings.scenario === 'legacy-stale-cache' ? 'cache' : ['cache', 'error'].includes(settings.scenario) ? settings.scenario : null }, at)
      const html = htmlFor(tree, settings)
      const context = await browser.newContext({ viewport: { width: settings.width, height: settings.height }, deviceScaleFactor: 2, offline: true })
      let metrics, png
      try {
        await context.route('**/*', route => route.abort())
        const page = await context.newPage()
        await page.setContent(html)
        png = await captureStable(page)
        metrics = await measure(page)
        if (settings.family === 'large' && ['two-three', 'three-two', 'empty-three', 'three-empty'].includes(settings.scenario))
          metrics.focusAlignment = await focusAlignment(page, feed.days.slice(0, 2).map(day => day.day))
        const allowed = displayTitles(feed)
        metrics.unexpectedTruncations = metrics.truncated.filter(item => !allowed.has(item.text))
        if (settings.scenario === 'pending-comparison') {
          const pair = metrics.textPaint.filter(item => item.text === '课程设计讨论')
          const label = metrics.textPaint.find(item => item.text === '待确认' && item.url === pair[1]?.url)
          const time = metrics.textPaint.find(item => item.text === '14:00–15:00' && item.url === pair[1]?.url)
          metrics.pendingOpacityComparison = { confirmed: pair[0], pending: pair[1], time, label,
            visiblyWeaker: pair.length === 2 && pair[1].effectiveOpacity <= pair[0].effectiveOpacity * 0.55,
            readable: pair.length === 2 && pair[1].effectiveOpacity >= 0.5,
            noBlur: pair.length === 2 && pair.every(item => item.filters.length === 0),
            stateLabelPresent: !!label,
            // The user requested a stronger secondary treatment. Keep an
            // explicit 3:1 body floor and 4.5:1 state label; this is not an
            // assertion that intentionally faded small body text meets AA.
            contrastReadable: [pair[1], time].every(item => item?.contrast >= 3) && label?.contrast >= 4.5 }
        }
      } finally { await context.close() }
      await Promise.all([
        writeFile(join(out, id + '.png'), png),
        writeFile(join(out, id + '.html'), html), writeFile(join(out, id + '.tree.json'), JSON.stringify(tree, null, 2)),
      ])
      reports.push({ id, ...settings, ...metrics, pngSha256: createHash('sha256').update(png).digest('hex'), stableCaptureVerified: true })
      if (metrics.verticalOverflow > 0.5 || metrics.overflow.length || metrics.timeTruncations.length || metrics.statusPillTruncations.length || metrics.unexpectedTruncations.length || metrics.blurredTexts.length || (metrics.focusAlignment && !metrics.focusAlignment.passed) ||
          (metrics.pendingOpacityComparison && (!metrics.pendingOpacityComparison.visiblyWeaker || !metrics.pendingOpacityComparison.readable || !metrics.pendingOpacityComparison.noBlur || !metrics.pendingOpacityComparison.stateLabelPresent || !metrics.pendingOpacityComparison.contrastReadable)))
        console.error(JSON.stringify({ caseFailure: id, naturalHeight: metrics.naturalHeight, verticalOverflow: metrics.verticalOverflow,
          overflow: metrics.overflow, unexpectedTruncations: metrics.unexpectedTruncations, statusPillTruncations: metrics.statusPillTruncations,
          pendingOpacityComparison: metrics.pendingOpacityComparison, focusAlignment: metrics.focusAlignment, blurredTexts: metrics.blurredTexts }))
    }
    const order = item => ['light', 'dark'].indexOf(item.appearance) * 6 + ['today', 'deadline'].indexOf(item.param) * 3 + ['small', 'medium', 'large'].indexOf(item.family)
    const normal = reports.filter(item => item.scenario === 'normal' && ['small', 'medium', 'large'].includes(item.family) &&
      ['today', 'deadline'].includes(item.param) && [155, 329].includes(item.width)).sort((a, b) => order(a) - order(b))
    const tiles = await Promise.all(normal.map(async item => {
      const png = await readFile(join(out, item.id + '.png'))
      return '<figure><figcaption>' + escape((item.param === 'today' ? '日程' : '截止') + ' · ' + item.family + ' · ' + item.appearance) + '</figcaption><img width="' + item.width + '" height="' + item.height + '" src="data:image/png;base64,' + png.toString('base64') + '"></figure>'
    }))
    const board = '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:28px;background:#e9edf2;font:14px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#263241}h1{font-size:20px;margin:0 0 8px}p{font-size:12px;margin:0 0 20px;color:#596574}.grid{display:grid;grid-template-columns:175px 349px 349px;gap:22px;align-items:start}figure{margin:0}figcaption{margin:0 0 8px;font-size:12px}img{display:block;border-radius:18px}</style><h1>时序日程 · Scriptable UI 布局预览</h1><p>合成数据 · 2026年12月10日 10:00 · CSS 模拟实际脚本执行树，非 iPhone 真机截图</p><div class="grid">' + tiles.join('') + '</div>'
    const boardContext = await browser.newContext({ viewport: { width: 973, height: 1100 }, deviceScaleFactor: 2, offline: true })
    try {
      const page = await boardContext.newPage()
      await page.setContent(board)
      await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
      await writeFile(join(out, 'overview.png'), await captureStable(page, { fullPage: true }))
    } finally { await boardContext.close() }
    await writeFile(join(out, 'overview.html'), board)
    // Keep the original three-size overview and make the expanded surfaces
    // readable at their own proportions on a separate five-family board.
    const profiles = [
      ['small', 155], ['medium', 329], ['large', 329],
      ['extraLarge', 634], ['extraLargePortrait', 364],
    ]
    const familyNames = { small: '小号 · 单日重点', medium: '中号 · 五日速览', large: '大号 · 前两日并列',
      extraLarge: '超大横向 · 五日展开', extraLargePortrait: '超大纵向 · 五日分区' }
    const sizeTiles = await Promise.all(['light', 'dark'].flatMap(appearance => profiles.map(async ([family, width]) => {
      const item = reports.find(item => item.family === family && item.width === width && item.scenario === 'normal' && item.param === 'today' && item.appearance === appearance)
      const png = await readFile(join(out, item.id + '.png'))
      return '<figure class="' + family + '"><figcaption>' + escape(familyNames[family] + ' · ' + appearance + ' · ' + item.width + '×' + item.height) + '</figcaption><img width="' + item.width + '" height="' + item.height + '" src="data:image/png;base64,' + png.toString('base64') + '"></figure>'
    })))
    const sizesBoard = '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:28px;background:#e9edf2;font:14px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#263241}h1{font-size:20px;margin:0 0 8px}p{font-size:12px;margin:0 0 20px;color:#596574}.grid{display:grid;grid-template-columns:283px 329px 364px;gap:22px;align-items:start}figure{margin:0}figcaption{font-size:12px;margin:0 0 8px}img{display:block;border-radius:18px}.extraLarge{grid-column:1 / span 2}.extraLargePortrait{grid-column:3}</style><h1>时序日程 · 五种尺寸分别设计</h1><p>同一组合成数据与原生脚本执行树的 CSS 模拟；超大画布是测试边界，不是 iPhone / iPad 实测尺寸。</p><div class="grid">' + sizeTiles.join('') + '</div>'
    const sizeContext = await browser.newContext({ viewport: { width: 1076, height: 1300 }, deviceScaleFactor: 2, offline: true })
    try {
      const page = await sizeContext.newPage()
      await page.setContent(sizesBoard)
      await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
      await writeFile(join(out, 'overview-sizes.png'), await captureStable(page, { fullPage: true }))
    } finally { await sizeContext.close() }
    await writeFile(join(out, 'overview-sizes.html'), sizesBoard)
    for (const appearance of ['light', 'dark']) for (const [scenario, id, title] of [
      ['normal', 'expanded-comparison', '超大纵向与横向 · 五日明细'],
      ['crowded', 'expanded-crowded', '超大纵向与横向 · 密集日程'],
    ]) {
      const selected = [['extraLargePortrait', 364], ['extraLarge', 634]].map(([family, width]) => reports.find(item =>
        item.family === family && item.width === width && item.scenario === scenario && item.param === 'today' && item.appearance === appearance))
      const images = await Promise.all(selected.map(async item => ({ label: familyNames[item.family] + ' · ' + item.width + '×' + item.height,
        png: await readFile(join(out, item.id + '.png')) })))
      // Individual figures keep their intrinsic dimensions; unlike an image
      // generation target, a family comparison must not scale both to one size.
      const html = '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:20px;background:#e9edf2;color:#263241;font:12px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}h1{font-size:16px;margin:0 0 16px}.pair{display:flex;gap:20px;align-items:start}figure{margin:0}figcaption{margin:0 0 8px;font-size:11px}img{display:block}p{font-size:10px;line-height:1.5}</style><h1>' + escape(title + ' · ' + appearance) + '</h1><div class="pair">' + images.map((item, index) => '<figure><figcaption>' + escape(item.label) + '</figcaption><img width="' + selected[index].width + '" height="' + selected[index].height + '" src="data:image/png;base64,' + item.png.toString('base64') + '"></figure>').join('') + '</div><p>合成数据；保持实际脚本字体及模拟画布比例，非真机截图。源码 ' + sourceSha256.slice(0, 12) + '</p>'
      const context = await browser.newContext({ viewport: { width: 1058, height: 730 }, deviceScaleFactor: 2, offline: true })
      let png
      try {
        const page = await context.newPage(); await page.setContent(html)
        await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
        png = await captureStable(page, { fullPage: true })
      } finally { await context.close() }
      await Promise.all([writeFile(join(out, id + '-' + appearance + '.png'), png), writeFile(join(out, id + '-' + appearance + '.html'), html)])
      comparisons.push({ id: id + '-' + appearance, actualCases: selected.map(item => item.id), actualPngSha256: selected.map(item => item.pngSha256),
        comparisonSha256: createHash('sha256').update(png).digest('hex'), stableCaptureVerified: true, fit: 'intrinsic family-specific dimensions' })
    }
    // Explicitly exercise raw unknown/missing values and app previews instead
    // of silently normalizing them inside the mock to a known family.
    for (const fixture of [
      { id: 'unknown-family', family: 'futureWidget', runsInWidget: true },
      { id: 'missing-family-widget', family: null, runsInWidget: true },
      { id: 'app-default', family: null, runsInWidget: false },
      { id: 'app-portrait', family: null, runsInWidget: false, queryParameters: { family: 'extraLargePortrait' } },
      { id: 'app-wide', family: null, runsInWidget: false, queryParameters: { family: 'extraLarge' } },
    ]) {
      const tree = await runScript(source, widgetPreviewFeed(), { ...fixture, param: 'today', width: 364, height: 590, appearance: 'light', allowErrorState: true }, at)
      const texts = [], urls = []
      const visit = node => { if (node.kind === 'text') texts.push(node.text); if (node.url) urls.push(node.url); node.children?.forEach(visit) }
      visit(tree)
      familyDiagnostics.push({ ...fixture, texts, urls, presentedFamily: tree.presentedFamily || null,
        unsupportedMessagePresent: texts.includes('此组件尺寸暂不支持'),
        incorrectlyUsedMediumAgenda: ['unknown-family', 'missing-family-widget'].includes(fixture.id) &&
          new Set(urls.filter(url => url.includes('?view=today&date=')).map(url => new URL(url).searchParams.get('date'))).size >= 5 })
      await writeFile(join(out, 'family-' + fixture.id + '.tree.json'), JSON.stringify(tree, null, 2))
    }
    if (reference) {
      for (const [width, height] of [[329, 345], [364, 382]]) {
        const actual = reports.find(item => item.scenario === 'normal' && item.family === 'large' && item.param === 'today' && item.appearance === 'light' && item.width === width)
        const actualPng = await readFile(join(out, actual.id + '.png'))
        const id = 'reference-comparison-' + width + 'x' + height
        const referenceWidth = reference.readUInt32BE(16), referenceHeight = reference.readUInt32BE(20)
        const aspectMismatchPercent = Math.round(Math.abs((referenceWidth / referenceHeight) / (width / height) - 1) * 10000) / 100
        const board = await captureImageBoard(browser, out, id, '选定参考与实际脚本 · 同比例 QA', [
          { label: '选定浅稿 · contain 等比置入 ' + width + '×' + height, png: reference },
          { label: '实际脚本 · 原生 ' + width + '×' + height + ' CSS 布局模拟', png: actualPng },
        ], width, height, '合成数据 · 2026年12月10日 10:00 · 参考原图 ' + referenceWidth + '×' + referenceHeight + ' 与目标宽高比差 ' + aspectMismatchPercent + '%，等比留白；右侧实现没有为匹配参考而整体缩小。非 iPhone 真机截图 · 源码 ' + sourceSha256.slice(0, 12))
        comparisons.push({ ...board, actualCase: actual.id, actualPngSha256: actual.pngSha256, aspectMismatchPercent,
          reference: resolve(values['--reference']), referenceSha256: createHash('sha256').update(reference).digest('hex'),
          fit: 'contain; implementation remains native screenshot dimensions' })
      }
    }
    for (const [width, height] of [[329, 345], [364, 382]]) {
      for (const [scenario, id, title, note] of [
        ['normal', 'theme-comparison', '浅色与深色 · 实际脚本对照', '同一组合成数据与时间；两个主题均为实际脚本 CSS 布局模拟，非 iPhone 真机截图。'],
        ['pending-comparison', 'pending-comparison', '待确认弱化 · 同排可读性对照', '每张组件左列为已确认，右列为关联待确认日程；课程标题和时间相同。记录实际计算 opacity，无 blur；状态与时间保持可读。非 iPhone 真机截图。'],
      ]) {
        const cases = ['light', 'dark'].map(appearance => reports.find(item => item.scenario === scenario && item.family === 'large' && item.param === 'today' && item.appearance === appearance && item.width === width))
        const images = await Promise.all(cases.map(async item => ({ label: item.appearance === 'light' ? '浅色 · 实际脚本' : '深色 · 实际脚本', png: await readFile(join(out, item.id + '.png')) })))
        comparisons.push({ ...await captureImageBoard(browser, out, id + '-' + width + 'x' + height, title, images, width, height, note),
          actualCases: cases.map(item => item.id), actualPngSha256: cases.map(item => item.pngSha256) })
      }
    }
  } finally { await browser.close() }
  const failures = reports.filter(item => item.verticalOverflow > 0.5 || item.overflow.length || item.timeTruncations.length || item.statusPillTruncations.length || item.unexpectedTruncations.length || item.blurredTexts.length || (item.focusAlignment && !item.focusAlignment.passed) ||
    (item.pendingOpacityComparison && (!item.pendingOpacityComparison.visiblyWeaker || !item.pendingOpacityComparison.readable || !item.pendingOpacityComparison.noBlur || !item.pendingOpacityComparison.stateLabelPresent || !item.pendingOpacityComparison.contrastReadable)))
  const report = {
    status: 'complete', kind: 'Scriptable layout simulation', note: 'Executes actual Dayfold.js with synthetic data; browser CSS approximates native stacks and font metrics. Not an iPhone screenshot or native layout guarantee. Title truncation is allowed; complete time text must fit. minimumScaleFactor is captured but not simulated.',
    capturePipeline: 'Fresh fixed-viewport browser context per case; two requestAnimationFrame waits; two consecutive bitwise-identical PNG captures before adding the temporary measurement clone.',
    sourceSha256, at: new Date(at).toISOString(), timezone: 'Asia/Shanghai', syntheticOnly: true,
    cases: reports.length, failures: failures.map(item => item.id), comparisons, reports, alignmentModelCheck,
    familyDiagnostics, familyDiagnosticFailures: familyDiagnostics.filter(item => item.incorrectlyUsedMediumAgenda ||
      (['unknown-family', 'missing-family-widget'].includes(item.id) && !item.unsupportedMessagePresent) ||
      (item.id === 'app-default' && item.presentedFamily !== 'large') ||
      (item.id === 'app-portrait' && item.presentedFamily !== 'extraLargePortrait') ||
      (item.id === 'app-wide' && item.presentedFamily !== 'extraLarge')).map(item => item.id),
  }
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ out, cases: reports.length, failures: failures.length, sourceSha256, failedCases: report.failures,
    familyDiagnosticFailures: report.familyDiagnosticFailures }, null, 2))
  if (failures.length || report.familyDiagnosticFailures.length || !alignmentModelCheck.passed) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { console.error(error.stack); process.exitCode = 1 })
