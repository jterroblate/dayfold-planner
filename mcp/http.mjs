import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createPlannerMcp } from './tools.mjs'

// Auth and origin checks happen in the outer HTTP router before this handler.
export async function handleMcpHttp(req, res, config) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' }).end()
    return
  }
  let body
  try {
    let bytes = 0
    const chunks = []
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > 256 * 1024) {
        res.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Invalid JSON' },
      }),
    )
    return
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  // The router derives this address from server.address(), including explicit LAN bindings.
  const label = req.headers['x-planner-client']
  const clientName =
    typeof label === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(label)
      ? 'MCP:' + label
      : 'MCP'
  const server = createPlannerMcp({
    ...config,
    clientName,
    trustedListener: true,
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  } finally {
    await server.close()
  }
}
