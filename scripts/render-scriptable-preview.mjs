#!/usr/bin/env node
// Layout simulation of the shipping Scriptable source, not WidgetKit or iPhone rendering.
// No database, credentials, iCloud directory, server, or network is used.
import vm from 'node:vm'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'

const previewSizes = {
  small: [155, 155], medium: [329, 155], large: [329, 345],
  extraLarge: [715, 342], extraLargePortrait: [364, 590],
}

function options(argv) {
  const values = {}
  const valid = new Set(['feed', 'out', 'family', 'width', 'height', 'at', 'param', 'appearance', 'screen-width', 'screen-height'])
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help') return { help: true }
    const key = argv[i].replace(/^--/, '')
    if (!argv[i].startsWith('--') || !valid.has(key) || !argv[i + 1] || argv[i + 1].startsWith('--'))
      throw Error('Unknown or missing option: ' + argv[i])
    values[key] = argv[++i]
  }
  const family = values.family || 'large'
  if (!Object.hasOwn(previewSizes, family)) throw Error('Invalid widget family')
  const width = Number(values.width || previewSizes[family][0])
  const height = Number(values.height || previewSizes[family][1])
  if (![width, height].every(value => Number.isInteger(value) && value >= 100 && value <= 1200))
    throw Error('Width and height must be integers from 100 to 1200')
  const appearance = values.appearance || 'light'
  if (!['light', 'dark'].includes(appearance)) throw Error('Appearance must be light or dark')
  let screenSize
  if (values['screen-width'] || values['screen-height']) {
    const dimensions = [Number(values['screen-width']), Number(values['screen-height'])]
    if (!dimensions.every(value => Number.isInteger(value) && value >= 100 && value <= 3000))
      throw Error('Provide both --screen-width and --screen-height as integers from 100 to 3000')
    screenSize = { width: dimensions[0], height: dimensions[1] }
  }
  return { ...values, family, width, height, appearance, ...(screenSize ? { screenSize } : {}) }
}

export function synthetic(at) {
  const zone = 'Asia/Shanghai'
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date(at))
  const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400000).toISOString().slice(0, 10)
  const event = (day, hour, title, status = 'todo') => ({
    title, status, startAt: day + 'T' + hour + ':00+08:00',
    endAt: day + 'T' + String(Number(hour.slice(0, 2)) + 1).padStart(2, '0') + hour.slice(2) + ':00+08:00',
  })
  const tentative = (day, title, range = '19:00–20:00') => ({
    title: title + '可约｜' + range + '（待确认）', status: 'todo', role: 'start',
    tentative: true, at: day + 'T19:00:00+08:00',
  })
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = shift(index)
    const titles = index < 2
      ? ['雅思阅读精讲与课堂练习', '高考词汇串讲', 'GRE 长难句分析课程']
      : ['英语阅读训练', '口语课堂讨论']
    const events = index === 4 ? [] : titles.map((title, i) => event(day, ['09:00', '13:00', '16:00'][i], title, i === 0 && index === 0 ? 'in_progress' : 'todo'))
    const tasks = index === 4 ? [] : [tentative(day, '晚间口语加课')]
    return { day, events, tasks, eventCount: events.length, taskCount: tasks.length }
  })
  return {
    schema: 1, zone, day: today, at: new Date(at).toISOString(), rangeDays: 7,
    editorURL: 'https://planner.example.com',
    events: days[0].events, tasks: days[0].tasks,
    eventCount: days[0].eventCount, taskCount: days[0].taskCount, days,
    deadlines: [{ title: '完成课程材料整理', dueAt: shift(3) + 'T18:00:00+08:00', startAt: today + 'T08:00:00+08:00', progress: 35 }],
  }
}

export function runScript(source, feed, settings, at) {
  let nextId = 0, captured, completed = false
  const color = value => value?.hex || '#193E35'
  class Size { constructor(width, height) { Object.assign(this, { width, height }) } }
  class Rect { constructor(x, y, width, height) { Object.assign(this, { x, y, width, height }) } }
  class Color {
    constructor(hex, alpha = 1) { Object.assign(this, { hex: hex.startsWith('#') ? hex : '#' + hex, alpha }) }
    static dynamic(light, dark) { return settings.appearance === 'dark' ? dark : light }
  }
  class Node {
    constructor(kind, extra = {}) { Object.assign(this, { id: ++nextId, kind, direction: kind === 'widget' ? 'column' : 'row', children: [] }, extra) }
    addStack() { const node = new Node('stack'); this.children.push(node); return node }
    addText(text) { const node = new Node('text', { text: String(text) }); this.children.push(node); return node }
    addSpacer(length) { const node = new Node('spacer', { length: length ?? null }); this.children.push(node); return node }
    addImage(image) { const node = new Node('image', { image }); node.leftAlignImage = () => {}; this.children.push(node); return node }
    layoutHorizontally() { this.direction = 'row' }
    layoutVertically() { this.direction = 'column' }
    centerAlignContent() { this.alignment = 'center' }
    topAlignContent() { this.alignment = 'start' }
    bottomAlignContent() { this.alignment = 'end' }
    setPadding(top, right, bottom, left) { this.padding = [top, right, bottom, left] }
    setAction(label, options) { this.action = { label, ...options } }
    async presentMedium() { this.presentedFamily = 'medium' }
    async presentLarge() { this.presentedFamily = 'large' }
    async presentSmall() { this.presentedFamily = 'small' }
    async presentExtraLarge() { this.presentedFamily = 'extraLarge' }
    async presentExtraLargePortrait() { this.presentedFamily = 'extraLargePortrait' }
  }
  class ListWidget extends Node { constructor() { super('widget') } }
  class DrawContext {
    constructor() { this.rects = []; this.fill = '#000000' }
    setFillColor(value) { this.fill = color(value) }
    fillRect(rect) { this.rects.push({ ...rect, fill: this.fill }) }
    getImage() { return { size: this.size, rects: this.rects } }
  }
  const Font = Object.fromEntries([
    ['systemFont', 400], ['mediumSystemFont', 500], ['semiboldSystemFont', 600], ['boldSystemFont', 700],
    ['monospacedSystemFont', 400], ['monospacedDigitSystemFont', 400],
  ].map(([name, weight]) => [name, size => ({ size, weight })]))
  const data = JSON.stringify(feed), logicalPath = '/mock-scriptable/dayfold-widget-v1.json'
  const fileManager = {
    documentsDirectory: () => '/mock-scriptable', joinPath: (parent, name) => parent + '/' + name,
    fileExists: path => path === logicalPath, isFileDownloaded: path => path === logicalPath,
    downloadFileFromiCloud: async path => { if (path !== logicalPath) throw Error('Mock path unavailable') },
    readString: path => { if (path !== logicalPath) throw Error('Mock path unavailable'); return settings.feedMode ? null : data },
  }
  const localFiles = new Map()
  if (settings.feedMode === 'cache') localFiles.set('/mock-local-library/dayfold-widget-v1-last-good.json', data)
  const localFileManager = {
    libraryDirectory: () => '/mock-local-library', joinPath: (dir, name) => dir + '/' + name,
    fileExists: path => localFiles.has(path), readString: path => localFiles.get(path) ?? null,
    writeString: (path, raw) => localFiles.set(path, raw), remove: path => localFiles.delete(path),
  }
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [at])) }
    static now() { return at }
  }
  const screen = settings.family === 'extraLarge' ? [1024, 1366]
    : settings.family === 'small'
    ? ({ 170: [430, 932], 141: [320, 568], 148: [375, 667] }[settings.width] || [375, 812])
    : ({ 364: [430, 932], 338: [393, 852], 360: [414, 896], 348: [414, 736], 321: [375, 667], 292: [320, 568] }[settings.width] || [375, 812])
  const context = vm.createContext({
    Date: FixedDate, Intl, ListWidget, Size, Rect, Color, Font, DrawContext,
    Device: { systemVersion: () => settings.systemVersion || '17.0', screenSize: () =>
      Object.hasOwn(settings, 'screenSize') ? settings.screenSize : new Size(...screen) },
    config: { widgetFamily: settings.family, runsInWidget: settings.runsInWidget ?? true },
    args: { widgetParameter: settings.param || 'today', queryParameters: settings.queryParameters || {} },
    FileManager: { iCloud: () => fileManager, local: () => localFileManager },
    URLScheme: { forRunningScript: () => 'scriptable:///run/Dayfold' },
    Script: { setWidget: value => { captured = value }, complete: () => { completed = true } },
    console: { log() {}, warn() {}, error() {} },
  })
  const execution = new vm.Script('(async () => {\n' + source + '\n})()', { filename: 'Dayfold.js' }).runInContext(context, { timeout: 5000 })
  return execution.then(() => {
    if (!completed || !captured) throw Error('Scriptable source did not publish a completed widget')
    const tree = JSON.parse(JSON.stringify(captured))
    const texts = []
    const visit = node => { if (node.kind === 'text') texts.push(node.text); node.children?.forEach(visit) }
    visit(tree)
    if (texts.includes('等待数据') && settings.feedMode !== 'error' && !settings.allowErrorState)
      throw Error('Scriptable render entered its error state: ' + texts.slice(-1)[0])
    return tree
  })
}

const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
const cssColor = value => {
  const hex = value?.hex || '#193E35'
  if (value?.alpha != null && value.alpha < 1 && /^#[0-9a-f]{6}$/i.test(hex))
    return hex + Math.max(0, Math.min(255, Math.round(value.alpha * 255))).toString(16).padStart(2, '0')
  return hex
}
export function htmlFor(tree, settings) {
  function render(node, parentDirection = 'column') {
    const css = [], attrs = ['data-node="' + node.id + '"', 'data-kind="' + node.kind + '"']
    const intrinsicPill = node.kind === 'stack' && node.direction === 'row' && node.padding && node.backgroundColor &&
      node.children.length === 1 && node.children[0].kind === 'text'
    if (intrinsicPill) attrs.push('data-pill="true"')
    if (node.url) attrs.push('data-url="' + escape(node.url) + '"')
    const size = node.size || {}
    if (size.width > 0) css.push('width:' + size.width + 'px', 'flex-shrink:0', 'flex-grow:0')
    if (size.height > 0) css.push('height:' + size.height + 'px', 'flex-shrink:0')
    if (node.padding) css.push('padding:' + node.padding.map(value => value + 'px').join(' '))
    if (node.backgroundColor) css.push('background:' + cssColor(node.backgroundColor))
    if (node.cornerRadius) css.push('border-radius:' + node.cornerRadius + 'px')
    if (node.borderWidth) css.push('border:' + node.borderWidth + 'px solid ' + cssColor(node.borderColor))
    if (node.kind === 'text') {
      const font = node.font || { size: 12, weight: 400 }
      css.push('font-size:' + font.size + 'px', 'font-weight:' + font.weight, 'color:' + cssColor(node.textColor))
      if (node.textOpacity != null) css.push('opacity:' + node.textOpacity)
      if (node.lineLimit === 1) css.push('white-space:nowrap', 'text-overflow:ellipsis')
      else if (node.lineLimit > 1) css.push('display:-webkit-box', '-webkit-box-orient:vertical', '-webkit-line-clamp:' + node.lineLimit)
      return '<div class="text" ' + attrs.join(' ') + ' style="' + css.join(';') + '">' + escape(node.text) + '</div>'
    }
    if (node.kind === 'spacer') {
      if (node.length === null) css.push('flex:1 1 0px')
      else css.push('flex:0 0 ' + node.length + 'px', (parentDirection === 'row' ? 'width:' : 'height:') + node.length + 'px')
      return '<div class="spacer" ' + attrs.join(' ') + (node.length === null ? ' data-flex-spacer="true"' : '') + ' style="' + css.join(';') + '"></div>'
    }
    if (node.kind === 'image') {
      const size = node.imageSize || node.image?.size || { width: 120, height: 4 }
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size.width + '" height="' + size.height + '">' +
        (node.image?.rects || []).map(rect => '<rect x="' + rect.x + '" y="' + rect.y + '" width="' + rect.width + '" height="' + rect.height + '" fill="' + escape(rect.fill) + '"/>').join('') + '</svg>'
      return '<img ' + attrs.join(' ') + ' width="' + size.width + '" height="' + size.height + '" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '">'
    }
    css.push('flex-direction:' + node.direction)
    // Scriptable's content alignment is vertical, including on a vertical
    // stack. Keep the documented default at the top; mapping an explicit
    // vertical-stack alignment to CSS align-items tests the wrong axis.
    if (node.direction === 'column') {
      if (node.alignment) css.push('justify-content:' + (node.alignment === 'start' ? 'flex-start' : node.alignment === 'end' ? 'flex-end' : 'center'))
    } else if (node.alignment) css.push('align-items:' + node.alignment)
    if (node.spacing) css.push('gap:' + node.spacing + 'px')
    if (parentDirection === 'row' && !size.width) {
      css.push(intrinsicPill ? 'flex:0 0 auto' : 'flex:1 1 0px')
    }
    return '<div class="stack ' + node.kind + '" ' + attrs.join(' ') + (node.kind === 'widget' ? ' id="widget"' : '') +
      ' style="' + css.join(';') + '">' + node.children.map(child => render(child, node.direction)).join('') + '</div>'
  }
  return '<!doctype html><meta charset="utf-8"><title>Scriptable layout simulation</title><style>' +
    '*{box-sizing:border-box}html,body{margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}' +
    '.stack{display:flex;min-width:0;flex-shrink:0}.text{min-width:0;flex:0 1 auto;overflow:hidden;line-height:1.18;word-break:break-word}' +
    '.spacer{min-width:0;min-height:0}img{display:block;flex-shrink:0}' +
    '#widget{width:' + settings.width + 'px;height:' + settings.height + 'px;overflow:hidden}' +
    '</style>' + render(tree)
}

async function main() {
  const settings = options(process.argv.slice(2))
  if (settings.help) {
    console.log('Layout simulation only; not an iPhone screenshot.\nnode scripts/render-scriptable-preview.mjs [--feed JSON] [--out PNG] [--family small|medium|large|extraLarge|extraLargePortrait] [--width 364] [--height 590] [--screen-width 430 --screen-height 932] [--at ISO] [--param today|deadline|+2] [--appearance light|dark]\nWidth/height set the simulated capture bounds; they are not injected as a native widgetSize API.')
    return
  }
  const explicitFeed = settings.feed ? JSON.parse(await readFile(resolve(settings.feed), 'utf8')) : null
  const at = Date.parse(settings.at || explicitFeed?.at || '2030-01-09T07:00:00+08:00')
  if (!Number.isFinite(at)) throw Error('Invalid --at ISO timestamp')
  const feed = explicitFeed || synthetic(at)
  const sourcePath = fileURLToPath(new URL('../apple/scriptable/Dayfold.js', import.meta.url))
  const source = await readFile(sourcePath, 'utf8')
  const tree = await runScript(source, feed, settings, at)
  const html = htmlFor(tree, settings)
  let out = resolve(settings.out || 'docs/previews/scriptable-layout-' + settings.family + '-' + settings.width + 'x' + settings.height + '.png')
  if (!extname(out)) out += '.png'
  if (extname(out).toLowerCase() !== '.png') throw Error('--out must be a PNG path')
  const stem = out.slice(0, -4)
  await mkdir(dirname(out), { recursive: true })
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  let metrics, png
  try {
    const context = await browser.newContext({ viewport: { width: settings.width, height: settings.height }, deviceScaleFactor: 2, offline: true })
    await context.route('**/*', route => route.abort())
    const page = await context.newPage()
    await page.setContent(html)
    await page.evaluate(() => document.fonts.ready)
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await settle()
    const first = await page.screenshot({ scale: 'css', animations: 'disabled' })
    await settle()
    png = await page.screenshot({ scale: 'css', animations: 'disabled' })
    if (!first.equals(png)) throw Error('PNG capture is unstable; no verified image was published')
    metrics = await page.evaluate(() => {
      const root = document.querySelector('#widget'), frame = root.getBoundingClientRect()
      const boxes = [...root.querySelectorAll('[data-node]')]
      const overflowNodes = boxes.filter(node => {
        const box = node.getBoundingClientRect()
        return box.bottom > frame.bottom + 0.5 || box.right > frame.right + 0.5
      }).map(node => Number(node.dataset.node))
      const truncatedTextNodes = [...root.querySelectorAll('.text')].filter(node => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
        .map(node => Number(node.dataset.node))
      const natural = root.cloneNode(true)
      natural.removeAttribute('id')
      Object.assign(natural.style, { position: 'absolute', top: '0', left: '-10000px', width: frame.width + 'px', height: 'auto', overflow: 'visible' })
      // Root slack is excluded from natural height, while nested spacers must
      // keep anchoring content inside their fixed-height native columns.
      Array.from(natural.children).filter(node => node.hasAttribute('data-flex-spacer')).forEach(node => { node.style.flex = '0 0 0px'; node.style.height = '0px' })
      document.body.append(natural)
      const naturalHeight = natural.getBoundingClientRect().height
      natural.remove()
      return {
        captureWidth: frame.width, captureHeight: frame.height, scrollWidth: root.scrollWidth, scrollHeight: root.scrollHeight,
        naturalHeight: Math.round(naturalHeight * 100) / 100,
        verticalOverflow: Math.max(0, Math.round((naturalHeight - frame.height) * 100) / 100),
        overflowNodeIds: overflowNodes, truncatedTextNodeIds: truncatedTextNodes,
      }
    })
    await writeFile(out, png)
  } finally { await browser.close() }
  const report = {
    kind: 'layout simulation', note: 'CSS flex approximation of actual Dayfold.js execution; not an iPhone screenshot or a guarantee of iOS layout.',
    family: settings.family, appearance: settings.appearance, parameter: settings.param || 'today', at: new Date(at).toISOString(),
    source: sourcePath, sourceSha256: createHash('sha256').update(source).digest('hex'),
    feed: settings.feed ? 'explicit file' : 'synthetic only', minimumScaleFactor: 'captured in tree; not simulated',
    fontMetrics: 'local Chrome system font, line-height 1.18; differs from Scriptable/iOS',
    stableCaptureVerified: true, pngSha256: createHash('sha256').update(png).digest('hex'),
    screenSizeOverride: settings.screenSize || null, captureBoundsAreNativeMeasurement: false,
    ...metrics, screenshot: out,
  }
  await Promise.all([
    writeFile(stem + '.html', html), writeFile(stem + '.tree.json', JSON.stringify(tree, null, 2)),
    writeFile(stem + '.metrics.json', JSON.stringify(report, null, 2)),
    ...(!settings.feed ? [writeFile(stem + '.feed.json', JSON.stringify(feed, null, 2))] : []),
  ])
  console.log(JSON.stringify(report, null, 2))
  if (metrics.verticalOverflow > 0.5 || metrics.overflowNodeIds.length)
    console.error('WARNING: layout simulation exceeds its capture bounds; inspect the tree and image. This is not an iOS measurement.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { console.error('Layout simulation failed: ' + error.message); process.exitCode = 1 })
