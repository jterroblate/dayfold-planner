import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const validFingerprint = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const grantFile = dir => join(dir, 'mac-widget-grant.sha256')

// A user grant is tied to a single extension installation; only the fingerprint
// leaves its sandbox. Publishing a replacement immediately revokes the old grant.
export function grantMacWidget(dir, fingerprint) {
  if (!validFingerprint(fingerprint)) throw new Error('小组件配对指纹格式无效')
  const scratch = join(dir, '.mac-widget-grant-' + randomUUID())
  try {
    writeFileSync(scratch, fingerprint, { mode: 0o600, flag: 'wx' })
    renameSync(scratch, grantFile(dir))
  } finally {
    try { unlinkSync(scratch) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

export function hasMacWidgetGrant(dir, bearer, request, origin) {
  if (!/^df-widget-[0-9a-f]{64}$/.test(bearer ?? '')) return false
  if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress) ||
      !['localhost','127.0.0.1','[::1]'].includes(origin.hostname)) return false
  try {
    const expected = readFileSync(grantFile(dir), 'ascii')
    return validFingerprint(expected) && timingSafeEqual(
      Buffer.from(expected, 'hex'), createHash('sha256').update(bearer).digest()
    )
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('读取本机小组件授权记录失败')
    return false
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { grantMacWidget(resolve(process.env.PLANNER_DATA_DIR || '.planner'), process.argv[2]) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
