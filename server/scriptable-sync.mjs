import { run } from '../apple/scriptable/bridge.mjs'
import { recordSyncFailure } from './sync-state.mjs'

// Publish after a committed API mutation. Coalesce bursts, and never delay the
// response or mistake an iCloud failure for a failed database save.
export function createScriptableSync({ dataDir, getPort, sync = run, delay = 120 }) {
  let timer, running = false, queued = false, stopped = false
  const schedule = () => {
    if (stopped) return
    queued = true
    if (timer || running) return
    timer = setTimeout(async () => {
      timer = undefined
      queued = false
      running = true
      try {
        await sync('sync', { dataDir, port: getPort() })
      } catch {
        try { recordSyncFailure(dataDir) } catch {}
        // The menu's regular retry handles an unavailable drive or service.
        console.warn('日程已保存，小组件摘要暂未更新，将在后台重试。')
      } finally {
        running = false
        if (queued && !stopped) schedule()
      }
    }, delay)
    timer.unref()
  }
  return {
    schedule,
    stop() { stopped = true; clearTimeout(timer) },
  }
}
