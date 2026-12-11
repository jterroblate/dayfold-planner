---
name: dayfold-planner
description: 用本机个人日程助手查询、添加和调整个人日历、待办、截止时间及提醒。适用于“明天提醒我”“把这个排到日历”“帮我记个待办”“我周五有什么安排”等请求。用户明确指定另一日历或提醒应用时按其选择处理。
---

# 个人日程与提醒

在当前聊天调用 `personal-planner` 连接器的工具。相对日期先用 `get_context` 取得当前时间和工作台时区。用带偏移的 ISO 时间提交。若用户只想讨论计划或拟草稿，先展示方案；用户已给出清楚的单项写入指令时直接保存。

| 用户意图 | 实际操作 |
| --- | --- |
| “明早九点提醒我交稿” | 调用 `create_reminder`，传 `title`、带工作台时区的 `at` 和 `requestId`。若旧会话只提供 `create_task`，传相同标题、`startAt` 和 `startReminderMinutes: 0`。截止时间和日程时段分别按用户的实际要求设置。 |
| “明天十点到十一点开会，提前十分钟提醒” | 使用 `create_event`，包含 `startAt`、`endAt`、`reminderMinutes: 10`。 |
| “从下周三下午两点安排两小时整理资料” | 若是需要跟踪的工作，使用 `create_task_with_event` 同时保存任务和关联时段。独立预约只建日程。 |
| “任务开始前半小时提醒我” | 定位任务及计划开始时间，使用 `update_task` 修改 `startReminderMinutes: 30`。任务的 `reminderMinutes` 相对截止时间，负数为逾期后的分钟数。 |
| “我周五有什么安排”“把周五的会推迟半小时” | `get_schedule` 查询本地周五零点至周六零点的时间块。用 `list_tasks` 查询待办，用 `get_deadlines` 查截止。改期时用 `update_event` 更新同一 ID，带上最近查询的 version；有多个同名候选时先核对。 |

每次写入生成唯一 `requestId`，若同一写入超时重试，沿用原值。排多个时间块用 `preview_schedule`，用户确认具体时段后用 `apply_schedule`。如遇冲突，告知重叠时间，请用户选择再写。只在工具返回成功后报告保存的事项、当地时间和提醒设置。一次性提醒的返回值和 `get_context` 的 `notifications` 字段说明 Mac 投递状态。按实际返回说明投递条件，有无弹窗取决于 Mac 系统通知权限。

工具未出现在聊天中时，告诉用户在 WorkBuddy 的「技能 · 连接器」里打开自定义 MCP 管理，检查 `personal-planner` 是否已信任并启用。恢复连接后继续原请求。始终用产品连接器保存日程记录。

排程确认必须提交本次 `preview_schedule` 返回的原样 `events`、`previewToken`、`confirmed: true` 和唯一 `requestId`；预览过期或预算变化时重新预览并确认，不手改候选。结果未知时沿用同一请求查证。`get_context` 的工作台版本和同步状态只证明相应阶段，手机／主屏未知时如实说明。
