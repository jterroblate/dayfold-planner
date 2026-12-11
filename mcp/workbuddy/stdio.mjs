// Source-install entry point. stdout belongs exclusively to the MCP protocol.
import { readFile, lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localApiUrl } from './setup.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.PLANNER_DATA_DIR = resolve(process.env.PLANNER_DATA_DIR || resolve(root, '.planner'))
process.env.PLANNER_API_URL = localApiUrl(process.env.PLANNER_API_URL)
process.env.PLANNER_CLIENT_NAME = 'WorkBuddy'
if (!process.env.PLANNER_TOKEN) {
  try {
    const path = resolve(process.env.PLANNER_DATA_DIR, 'credentials.json')
    const entry = await lstat(path)
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > 64 * 1024) throw Error()
    const token = JSON.parse(await readFile(path, 'utf8')).token
    if (typeof token !== 'string' || !token.trim()) throw Error()
    process.env.PLANNER_TOKEN = token
  } catch {
    console.error('未能读取本人的日程凭据。请先从项目目录启动 npm start，并确认数据目录一致。')
    process.exit(1)
  }
}
await import('../stdio.mjs')
