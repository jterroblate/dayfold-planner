import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { openStore, secret } from '../server/db.mjs'

const entry = fileURLToPath(new URL('../server/index.mjs', import.meta.url))

test(
  'normal Quit drains a pending save before closing SQLite',
  { timeout: 8000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'planner-drain-'))
    const token = secret()
    const server = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        PLANNER_DATA_DIR: dir,
        PLANNER_TOKEN: token,
        PORT: 0,
        HOST: '127.0.0.1',
        PLANNER_NOTIFICATIONS: 'off',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stderr.resume()
    const exit = once(server, 'exit')
    t.after(async () => {
      if (server.exitCode === null && server.signalCode === null) {
        server.kill('SIGKILL')
        await exit
      }
      await rm(dir, { recursive: true, force: true })
    })
    const [announcement] = await once(server.stdout, 'data')
    const base = announcement.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    const received = []
    const post = request(base + '/api/v1/tasks', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'last-save',
      },
    })
    const response = once(post, 'response')
    post.write('{"title":')
    // A separate round trip ensures the service has accepted the existing connection.
    const ping = await fetch(base + '/healthz')
    assert.equal(ping.status, 200)
    server.kill('SIGTERM')
    await new Promise((resolve) => setTimeout(resolve, 80))
    post.end('"退出时保存"}')
    const [reply] = await response
    for await (const chunk of reply) received.push(chunk)
    assert.equal(reply.statusCode, 201)
    const saved = JSON.parse(Buffer.concat(received))
    assert.equal((await exit)[0], 0)
    const db = openStore(dir)
    try {
      assert.equal(
        db.prepare('SELECT title FROM tasks WHERE id=?').get(saved.id).title,
        '退出时保存',
      )
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n, 1)
    } finally {
      db.close()
    }
  },
)

test(
  'a confirmed save and its retry receipt survive abrupt process exit and restore',
  { timeout: 8000 },
  async (t) => {
    const { cp } = await import('node:fs/promises')
    const { loadCredentials } = await import('../server/db.mjs')
    const root = await mkdtemp(join(tmpdir(), 'planner-recovery-'))
    const original = join(root, 'source'),
      restored = join(root, 'restored')
    t.after(() => rm(root, { recursive: true, force: true }))
    const key = loadCredentials(original).token
    async function boot(dir) {
      const child = spawn(process.execPath, [entry], {
        env: {
          ...process.env,
          PLANNER_DATA_DIR: dir,
          PORT: 0,
          HOST: '127.0.0.1',
          PLANNER_NOTIFICATIONS: 'off',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stderr.resume()
      const ended = once(child, 'exit')
      const [announcement] = await once(child.stdout, 'data')
      const base = announcement.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
      return {
        base,
        async end(signal) {
          if (child.exitCode === null && child.signalCode === null)
            child.kill(signal)
          await ended
        },
      }
    }
    const headers = {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'write-once',
    }
    const save = async (base) => {
      const res = await fetch(base + '/api/v1/tasks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: '备份中的任务', sortOrder: 2147483647 }),
      })
      assert.equal(res.status, 201)
      return res.json()
    }
    const first = await boot(original)
    let task
    try {
      task = await save(first.base)
    } finally {
      await first.end('SIGKILL')
    }
    await cp(original, restored, { recursive: true })
    const second = await boot(restored)
    try {
      assert.equal((await save(second.base)).id, task.id)
      const res = await fetch(second.base + '/api/v1/tasks', { headers })
      assert.deepEqual(
        (await res.json()).map((row) => row.id),
        [task.id],
      )
      // Maximum manual sort key still permits regular Quick Add.
      const next = await fetch(second.base + '/api/v1/tasks', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'next' },
        body: JSON.stringify({ title: '后续任务' }),
      })
      assert.equal(next.status, 201)
    } finally {
      await second.end('SIGTERM')
    }
  },
)

test(
  'desktop service releases its listening port after its launcher exits unexpectedly',
  { timeout: 8000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'planner-orphan-'))
    const script = `
    import {spawn} from 'node:child_process'
    const child = spawn(process.execPath,[process.argv[1]],{
      env:{...process.env,PLANNER_PARENT_PID:String(process.pid)},stdio:['ignore','pipe','ignore']
    })
    child.stdout.once('data',message=>{
      process.stdout.write(JSON.stringify([child.pid,message.toString()]),()=>process.exit(0))
    })
  `
    const launcher = spawn(
      process.execPath,
      ['--input-type=module', '-e', script, entry],
      {
        env: {
          ...process.env,
          PORT: 0,
          HOST: '127.0.0.1',
          PLANNER_DATA_DIR: dir,
          PLANNER_NOTIFICATIONS: 'off',
        },
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    const exited = once(launcher, 'exit')
    const [output] = await once(launcher.stdout, 'data')
    const [pid, announcement] = JSON.parse(output)
    const base = announcement.match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    let closed = false
    t.after(async () => {
      if (!closed) {
        try {
          process.kill(pid, 'SIGTERM')
        } catch {}
      }
      await rm(dir, { recursive: true, force: true })
    })
    await exited
    for (let tries = 0; tries < 40 && !closed; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      try {
        await fetch(base + '/healthz')
      } catch {
        closed = true
      }
    }
    assert.ok(closed)
  },
)
