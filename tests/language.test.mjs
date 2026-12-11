import test from 'node:test'
import assert from 'node:assert/strict'
import { languageAvailable, parseLanguage } from '../planning/language.mjs'
const env = {
  PLANNER_AI_URL: 'http://127.0.0.1:9990/v1/chat/completions',
  PLANNER_AI_MODEL: 'test',
}
const respond = (value) => async () =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] })
test('外部模型只产生待确认草稿，并限制可填写字段', async () => {
  const draft = await parseLanguage(
    '十天内完成课程',
    'Asia/Shanghai',
    new Date(),
    env,
    respond({
      kind: 'task',
      value: {
        title: '完成课程',
        dueAt: '2026-11-25T23:59:00+08:00',
        status: 'completed',
        id: 'arbitrary',
      },
    }),
  )
  assert.equal(draft.kind, 'task')
  assert.deepEqual(Object.keys(draft.value).sort(), ['dueAt', 'title'])
})
test('拒绝无效时间和未配置服务', async () => {
  assert.equal(languageAvailable({}), false)
  await assert.rejects(
    parseLanguage('测试', 'Asia/Shanghai', new Date(), {}),
    /配置/,
  )
  await assert.rejects(
    parseLanguage(
      '测试',
      'Asia/Shanghai',
      new Date(),
      env,
      respond({ kind: 'event', value: { title: '测试', startAt: 'tomorrow' } }),
    ),
    /ISO/,
  )
})
