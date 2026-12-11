import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readConfig, updateConfig } from '../phone-web/config.mjs'

const configModule = new URL('../phone-web/config.mjs', import.meta.url).href

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'planner-phone-config-'))
  const children = []
  t.after(async () => {
    for (const handle of children) {
      if (handle.child.exitCode === null && handle.child.signalCode === null)
        handle.child.kill('SIGKILL')
      await handle.exited
    }
    await rm(dir, { recursive: true, force: true })
  })
  const child = (code, ...args) => {
    const process = spawn(globalThis.process.execPath, ['--input-type=module', '-e', code, dir, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { NODE_NO_WARNINGS: '1' },
    })
    let output = '', errors = ''
    process.stdout.setEncoding('utf8')
    process.stderr.setEncoding('utf8')
    process.stdout.on('data', chunk => { output += chunk })
    process.stderr.on('data', chunk => { errors += chunk })
    const exited = new Promise((resolve, reject) => {
      process.once('error', reject)
      process.once('close', (code, signal) => resolve({ code, signal, errors }))
    })
    const ready = new Promise((resolve, reject) => {
      process.stdout.on('data', () => {
        if (output.includes('ready\n')) resolve()
      })
      exited.then(() => reject(Error('子进程尚未就绪即退出：' + errors)), reject)
    })
    const handle = { child: process, ready, exited }
    children.push(handle)
    return handle
  }
  return { dir, child }
}

test('真实 Node 进程同时更新配置，generation 和各进程计数均不丢失', { timeout: 15_000 }, async t => {
  const f = await fixture(t)
  updateConfig(f.dir, () => ({ enabled: false, provider: 'ngrok', origin: null, generation: 0, counts: {} }))
  const workers = 6, iterations = 12
  const code = `
    import { once } from 'node:events';
    import { updateConfig } from ${JSON.stringify(configModule)};
    const [dir, worker, loops] = process.argv.slice(1);
    const start = once(process.stdin, 'data');
    process.stdout.write('ready\\n');
    await start;
    process.stdin.destroy();
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < Number(loops); i++) {
      updateConfig(dir, previous => {
        // Keep the read-modify-write window open so concurrent writers really contend.
        Atomics.wait(pause, 0, 0, 2);
        return { ...previous, generation: previous.generation + 1,
          counts: { ...previous.counts, [worker]: (previous.counts[worker] || 0) + 1 } };
      });
    }
  `
  const handles = Array.from({ length: workers }, (_, index) => f.child(code, String(index), String(iterations)))
  await Promise.all(handles.map(handle => handle.ready))
  for (const handle of handles) handle.child.stdin.end('go\n')
  const results = await Promise.all(handles.map(handle => handle.exited))
  for (const result of results) assert.equal(result.code, 0, result.errors)
  const state = readConfig(f.dir)
  assert.equal(state.generation, workers * iterations)
  assert.deepEqual(state.counts, Object.fromEntries(Array.from({ length: workers }, (_, index) => [String(index), iterations])))
  assert.equal(state.enabled, false)
  assert.equal(state.origin, null)
})

test('持有真实 SQLite 写锁的进程 SIGKILL 后可直接更新，不需删除锁文件', { timeout: 10_000 }, async t => {
  const f = await fixture(t)
  updateConfig(f.dir, () => ({ enabled: false, provider: 'ngrok', origin: null, generation: 7 }))
  const holder = f.child(`
    import { DatabaseSync } from 'node:sqlite';
    import { join } from 'node:path';
    const db = new DatabaseSync(join(process.argv[1], 'iphone-web-control.sqlite'));
    db.exec('BEGIN IMMEDIATE');
    process.stdout.write('ready\\n');
    setInterval(() => {}, 1000);
  `)
  await holder.ready
  // Verify the child owns an effective lock, rather than merely reporting readiness.
  assert.throws(() => updateConfig(f.dir, previous => ({ ...previous, generation: 99 })), /locked|busy/i)
  assert.equal(readConfig(f.dir).generation, 7)
  assert.equal(holder.child.kill('SIGKILL'), true)
  assert.equal((await holder.exited).signal, 'SIGKILL')
  const recovered = updateConfig(f.dir, previous => ({ ...previous, generation: previous.generation + 1 }))
  assert.equal(recovered.generation, 8)
  assert.deepEqual(readConfig(f.dir), recovered)
  assert.equal(recovered.enabled, false)
  assert.equal(recovered.origin, null)
  assert.ok(!(await readdir(f.dir)).includes('.iphone-web-config.lock'))
})
