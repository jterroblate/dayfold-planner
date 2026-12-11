import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, secret } from '../server/db.mjs'
import { service, runMutation } from '../server/service.mjs'

test('bulk edits bind exact previews, allow atomic time swaps and preserve newly linked events on stale delete', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'planner-batch-'))
  const db = openStore(dir),
    planner = service(db, secret())
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const call = (method, path, body) =>
    runMutation(db, { method, path, body, actor: 'web' }, () =>
      planner.dispatch(method, path, new URLSearchParams(), body, 'web'),
    )
  const task = call('POST', '/tasks', { title: '任务' })
  const [first, second] = [9, 10].map((hour) =>
    call('POST', '/events', {
      title: String(hour),
      taskId: task.id,
      startAt: '2030-03-01T' + String(hour).padStart(2, '0') + ':00:00Z',
      endAt: '2030-03-01T' + String(hour + 1) + ':00:00Z',
    }),
  )
  const selected = [
    { id: first.id, version: 1, startAt: second.startAt, endAt: second.endAt },
    { id: second.id, version: 1, startAt: first.startAt, endAt: first.endAt },
  ]
  const replace = (items, confirmed = false, previewToken) =>
    call('POST', '/batch/reschedule', { items, confirmed, previewToken })
  assert.throws(
    () => replace(selected, true),
    (error) => error.code === 'STALE_PREVIEW',
  )
  assert.throws(
    () =>
      replace([
        selected[0],
        { ...selected[1], startAt: second.startAt, endAt: second.endAt },
      ]),
    (error) => error.code === 'TIME_CONFLICT',
  )
  const preview = replace(selected)
  assert.equal(planner.single('events', first.id).startAt, first.startAt)
  const applied = replace(selected, true, preview.previewToken)
  assert.equal(applied.events[0].startAt, second.startAt)
  assert.equal(applied.events[1].version, 2)
  const removeItems = [
    { type: 'task', id: task.id, version: 1 },
    { type: 'event', id: first.id, version: 2 },
  ]
  const remove = (confirmed = false, previewToken) =>
    call('POST', '/batch/delete', {
      items: removeItems,
      confirmed,
      previewToken,
    })
  const deletePreview = remove()
  assert.equal(deletePreview.detachedEvents[0].id, second.id)
  call('PATCH', '/events/' + second.id, { title: '改名' })
  assert.throws(
    () => remove(true, deletePreview.previewToken),
    (error) => error.code === 'STALE_PREVIEW',
  )
  assert.equal(planner.single('events', first.id).version, 2)
  const current = remove()
  remove(true, current.previewToken)
  assert.equal(planner.single('events', second.id).taskId, null)
  assert.throws(
    () => planner.single('tasks', task.id),
    (error) => error.status === 404,
  )
})
