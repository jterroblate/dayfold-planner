// Use an already connected SDK Client. The harness retains its normal model and consent loop.
export async function plannerFunctions(client) {
  const { tools } = await client.listTools()
  const allowed = new Set(tools.map((tool) => tool.name))
  return {
    tools: tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    })),
    async dispatch(toolCall) {
      if (
        toolCall.type !== 'function' ||
        !allowed.has(toolCall.function.name)
      ) {
        throw new Error('未注册的日程函数')
      }
      const result = await client.callTool({
        name: toolCall.function.name,
        arguments: JSON.parse(toolCall.function.arguments),
      })
      return {
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          success: !result.isError,
          result: result.content,
        }),
      }
    },
  }
}
