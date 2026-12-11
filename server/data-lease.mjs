// Cooperative local process leases. Only confirmed dead runtime records may be
// reaped under guard; stale backups, unknown entries and guards fail closed.
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const dataDirectoryId = dir => createHash('sha256').update(realpathSync(dir)).digest('hex')

export function dataLeaseDirectory(dir) {
  const actual = realpathSync(dir)
  return join(dirname(actual), '.dayfold-lease-' + dataDirectoryId(actual).slice(0, 24))
}

function safeDirectory(path) {
  const info = lstatSync(path)
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) ||
      (process.getuid && info.uid !== process.getuid()))
    throw Error('数据租约目录权限不安全；请在本机检查，勿自动删除锁。')
}

function acquire(dir, kind) {
  const source = lstatSync(dir)
  if (!source.isDirectory() || source.isSymbolicLink()) throw Error('数据目录必须为普通目录。')
  const control = dataLeaseDirectory(dir)
  try { mkdirSync(control, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  safeDirectory(control)
  const guard = join(control, 'guard')
  const until = Date.now() + 500
  for (;;) {
    try { mkdirSync(guard, { mode: 0o700 }); break } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (Date.now() >= until) throw Error('数据租约正被登记或存在残留 guard；请停止相关进程后人工检查租约目录。')
      // Bounded local registration retry, never wait for a runtime/backup to
      // stop and never remove another process's guard.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  const token = randomUUID()
  const file = join(control, `${kind}-${process.pid}-${token}.json`)
  try {
    for (const name of readdirSync(control)) {
      if (name === 'guard') continue
      if (!/^(runtime|backup)-[1-9]\d*-[a-f0-9-]{36}\.json$/.test(name))
        throw Error('数据租约存在未知条目；请人工检查租约目录。')
      const info = lstatSync(join(control, name))
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o077))
        throw Error('数据租约记录权限或类型不安全。')
      let owner
      try { owner = JSON.parse(readFileSync(join(control, name), 'utf8')) } catch { throw Error('数据租约记录损坏；请人工检查。') }
      if (!owner || !['runtime', 'backup'].includes(owner.kind) || !Number.isSafeInteger(owner.pid) || owner.pid < 1 ||
          name !== `${owner.kind}-${owner.pid}-${owner.token}.json`)
        throw Error('数据租约记录损坏；请人工检查。')
      try { process.kill(owner.pid, 0) } catch (error) {
        if (error.code === 'ESRCH' && owner.kind === 'runtime') {
          // This unique runtime record cannot become a new process's record.
          // All registrations are serialized by guard; never reap a live PID,
          // EPERM, a backup lease, an unknown entry or a malformed record.
          unlinkSync(join(control, name))
          continue
        }
        if (error.code === 'ESRCH') throw Error('存在已退出进程的残留备份租约；请停止相关进程后人工检查，程序不会自动清锁。')
        throw Error('无法核实数据租约所属进程；已拒绝操作。')
      }
      if (kind === 'backup' || owner.kind === 'backup')
        throw Error('数据目录仍有运行实例或受控备份；请先退出应用及辅助进程。')
    }
    writeFileSync(file, JSON.stringify({ kind, pid: process.pid, token }), { mode: 0o600, flag: 'wx' })
  } finally { rmdirSync(guard) }
  let released = false
  return () => {
    if (released) return
    // The unique pathname belongs only to this lease. No foreign marker or
    // directory is removed, including on a failed acquisition.
    try { unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
    released = true
  }
}

export const acquireRuntimeLease = dir => acquire(dir, 'runtime')
export const acquireBackupLease = dir => acquire(dir, 'backup')
