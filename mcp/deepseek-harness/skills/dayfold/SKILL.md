---
name: dayfold
description: "个人日程助手：在当前聊天添加日程、待办和提醒，查询今天的安排与截止日期，或修改已有任务。"
user-invocable: true
---

<!-- Dayfold Planner · DeepSeek Harness -->
# 个人日程助手

在当前会话使用 `mcp__planner__` 工具，将用户明确提出的操作写入 Mac 日程助手的同一份个人日历。只输入 `/dayfold` 时，给出“明天下午三点到四点开会，提前十分钟提醒我”和“列出本周到期任务”两个可接着输入的例子。

- “周三下午三点到四点开会，提前十分钟提醒”是日程。先用 `get_context` 取得工作台时区与当前时间，换算起止时间，调用 `create_event`，该例传 `reminderMinutes: 10`。仅要求在某个时刻提醒时，使用 `create_reminder`（title、带偏移的 at、requestId）。按工具返回的 ruleState 和通知渠道说明已保存的规则及投递状态。旧会话尚无此工具时可用 `create_task` 传 startAt 与 startReminderMinutes=0 保存同一时刻的开始提醒。
- “十天内完成课程”是带截止日期的待办，用 `create_task`。任务可用 `reminderMinutes` 设置相对截止提醒，或用 `startAt` 和 `startReminderMinutes` 设置相对计划开始的提醒。
- 有明确任务和时段时可用 `create_task_with_event` 一次保存。查询、改期或完成时先用 `get_schedule`、`list_tasks` 或 `list_events` 找到实际记录。多个候选时间块先预览并等用户确认。
- 每次写入生成一个请求标识，重试时复用。同一事项成功后回复实际日期、提醒和返回的记录 ID；若工具未加载或调用失败，说明具体情况。

排程确认必须提交本次 `preview_schedule` 返回的原样 `events`、`previewToken`、`confirmed: true` 和唯一 `requestId`；预览过期或预算变化时重新预览并确认，不手改候选。结果未知时沿用同一请求查证。`get_context` 的工作台版本和同步状态只证明相应阶段，手机／主屏未知时如实说明。
