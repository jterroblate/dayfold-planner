import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run, snapshot } from '../apple/scriptable/bridge.mjs'
import { syncStatus } from '../server/sync-state.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dayfold-sync-scope-'))
  const dataDir = join(root, 'data'), dir = join(root, 'drive')
  mkdirSync(dataDir, { mode: 0o700 })
  mkdirSync(dir, { mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const feed = (revision, minute, rangeDays) => ({
    ...snapshot([], [], { timezone: 'Asia/Shanghai' }, new Date(Date.UTC(2030, 0, 1, 0, minute)), rangeDays),
    revision,
  })
  const opts = { dataDir, dir }
  const published = () => JSON.parse(readFileSync(join(dir, 'dayfold-widget-v1.json'), 'utf8'))
  const status = () => run('status', opts)
  return { dataDir, feed, opts, published, status }
}

test('较新今日摘要阻止旧版本扩展后，七日请求保持等待直到完整范围真正发布', async t => {
  const f = fixture(t)
  await run('enable', { ...f.opts, fetchData: async (_data, _port, days) => f.feed(0, 0, days) })
  let finishExpansion
  const expansion = run('enable-week', {
    ...f.opts, fetchData: () => new Promise(resolve => { finishExpansion = resolve }),
  })
  assert.equal(typeof finishExpansion, 'function')
  // Expansion leaves the published one-day scope intact while fetching. A
  // concurrent regular sync therefore publishes one day at a newer revision.
  await run('sync', {
    ...f.opts, fetchData: async (_data, _port, days) => {
      assert.equal(days, 1)
      return f.feed(2, 2, days)
    },
  })
  finishExpansion(f.feed(1, 1, 7))
  const pending = await expansion
  assert.equal(pending.enabled, true)
  assert.equal(pending.rangeDays, 7)
  assert.equal(pending.pending, true)
  assert.ok(!pending.message.includes('已同步今天起七天'))
  assert.equal(f.published().revision, 2, 'scope expansion must never roll back the workspace revision')
  assert.equal(f.published().days, undefined)
  assert.deepEqual(await f.status(), {
    enabled: true, rangeDays: 7, pending: true, containerAvailable: true,
  })
  assert.equal(syncStatus(f.dataDir, { revision: 2 }).export.state, 'waiting')

  const complete = await run('sync', {
    ...f.opts, fetchData: async (_data, _port, days) => {
      assert.equal(days, 7, 'retry must fetch the requested expanded scope')
      return f.feed(2, 3, days)
    },
  })
  assert.equal(complete.rangeDays, 7)
  assert.equal(complete.pending, false)
  assert.equal(f.published().revision, 2)
  assert.equal(f.published().days.length, 7)
  assert.equal((await f.status()).pending, false)
  const state = syncStatus(f.dataDir, { revision: 2 })
  assert.equal(state.export.state, 'exported')
  assert.equal(state.export.exportedRevision, f.published().revision)
  assert.equal(state.export.exportedAt, f.published().at)
})

test('收缩为今日后，尚未返回的七日同步即使版本更高也不能恢复已撤回范围', async t => {
  const f = fixture(t)
  await run('enable-week', { ...f.opts, fetchData: async (_data, _port, days) => f.feed(2, 2, days) })
  assert.equal(f.published().days.length, 7)
  let finishWeek
  const oldWeek = run('sync', {
    ...f.opts, fetchData: (_data, _port, days) => {
      assert.equal(days, 7)
      return new Promise(resolve => { finishWeek = resolve })
    },
  })
  const reduced = await run('enable', {
    ...f.opts, fetchData: async (_data, _port, days) => {
      assert.equal(days, 1)
      return f.feed(3, 3, days)
    },
  })
  assert.equal(reduced.rangeDays, 1)
  assert.equal(reduced.pending, false)
  const expected = f.published()
  assert.equal(expected.days, undefined)
  finishWeek(f.feed(5, 5, 7))
  await oldWeek
  assert.deepEqual(f.published(), expected, 'a revoked generation cannot publish even a higher workspace revision')
  assert.deepEqual(await f.status(), {
    enabled: true, rangeDays: 1, pending: false, containerAvailable: true,
  })
  await run('sync', {
    ...f.opts, fetchData: async (_data, _port, days) => {
      assert.equal(days, 1)
      return f.feed(6, 6, days)
    },
  })
  assert.equal(f.published().revision, 6)
  assert.equal(f.published().days, undefined)
  assert.equal(syncStatus(f.dataDir, { revision: 6 }).export.state, 'exported')
})
