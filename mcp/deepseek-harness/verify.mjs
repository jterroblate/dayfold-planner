// A one-process read-only acceptance check for the installed DeepSeek Harness.
export const inject = ['tools', 'skills']
export async function apply(ctx) {
  const prefix = 'mcp__planner__'
  const deadline = Date.now() + 12000
  const report = (result, ok) => process.stdout.write('DAYFOLD_CHECK ' + JSON.stringify(result) + '\n', () => process.exit(ok ? 0 : 1))
  try {
    let ctxTool
    while (!(ctxTool = ctx.tools.get(prefix + 'get_context')) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve,100))
    }
    if (!ctxTool) throw Error('工具未出现在 DeepSeek Harness 注册表')
    const names = ctx.tools.definitions().map(tool => tool.name).filter(name => name.startsWith(prefix))
    const execution = {signal:AbortSignal.timeout(5000)}
    const result = await ctxTool.execute({},execution)
    const context = JSON.parse(result.content.find(part => part.type === 'text').text)
    const list = await ctx.tools.get(prefix + 'list_tasks').execute({},execution)
    const tasks = JSON.parse(list.content.find(part => part.type === 'text').text)
    if (typeof context.timezone !== 'string' || !Array.isArray(tasks)) throw Error('日程助手返回格式异常')
    const skill = await ctx.skills.get('dayfold', {cwd:process.cwd()})
    const catalog = await ctx.skills.list({cwd:process.cwd()})
    const visible = catalog.some(item => item.name === 'dayfold') && skill?.invocation?.userInvocable === true
    if (!visible || !skill.invocation.modelInvocable) throw Error('个人日程 /dayfold 未同时出现在用户和模型可用技能中')
    let checkedEvent
    if (process.env.DAYFOLD_CHECK_FROM && process.env.DAYFOLD_CHECK_TO && process.env.DAYFOLD_CHECK_EVENT_ID) {
      const result = await ctx.tools.get(prefix + 'get_schedule').execute({
        from:process.env.DAYFOLD_CHECK_FROM,to:process.env.DAYFOLD_CHECK_TO
      },execution)
      const schedule = JSON.parse(result.content.find(part => part.type === 'text').text)
      const records = Array.isArray(schedule) ? schedule : schedule.events
      const target = records?.find(item => item.id === process.env.DAYFOLD_CHECK_EVENT_ID)
      if (!target) throw Error('工作台未返回指定测试事件')
      checkedEvent = {id:target.id, reminderMinutes:target.reminderMinutes, startAt:target.startAt}
    }
    report({registeredTools:names.length,timezone:context.timezone,taskCount:tasks.length,checkedEvent,
      chatSkill:'/dayfold',skillSource:skill.provider,hasCreateReminder:names.includes(prefix+'create_reminder')}, true)
  } catch (error) {
    report({error:error.message}, false)
  }
}
