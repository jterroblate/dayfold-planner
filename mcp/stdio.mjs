import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createPlannerMcp } from './tools.mjs'

const localApi = 'http://127.0.0.1:4173/api/v1'
const apiBaseUrl = process.env.PLANNER_API_URL || localApi
let token = process.env.PLANNER_TOKEN
if (!token && apiBaseUrl === localApi) {
  const path = process.env.PLANNER_DATA_DIR
    ? resolve(process.env.PLANNER_DATA_DIR, 'credentials.json')
    : new URL('../.planner/credentials.json', import.meta.url)
  try {
    token = JSON.parse(await readFile(path, 'utf8')).token
  } catch {
    throw new Error('请先启动日程助手，或在本地 MCP 客户端设置 PLANNER_TOKEN')
  }
}
const label = process.env.PLANNER_CLIENT_NAME
const clientName =
  label && /^[A-Za-z0-9._:-]{1,64}$/.test(label) ? 'MCP:' + label : 'MCP-stdio'
const server = createPlannerMcp({ apiBaseUrl, token, clientName })
await server.connect(new StdioServerTransport())
