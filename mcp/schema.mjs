// Print the catalog registered by the same server used in production.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createPlannerMcp } from './tools.mjs'

const client = new Client({ name: 'schema-export', version: '1.0.0' })
const server = createPlannerMcp({
  apiBaseUrl: 'http://127.0.0.1:4173/api/v1',
  token: 'schema-export-only',
})
const [clientLink, serverLink] = InMemoryTransport.createLinkedPair()
try {
  await server.connect(serverLink)
  await client.connect(clientLink)
  console.log(JSON.stringify((await client.listTools()).tools, null, 2))
} finally {
  await client.close()
  await server.close()
}
