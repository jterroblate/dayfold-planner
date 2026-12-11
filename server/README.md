# 服务配置与 REST API

从项目根目录执行 `npm run build` 和 `npm start`。需要支持内置 SQLite 的 Node.js 22.13+。默认数据目录锚定项目的 `.planner/`；`PLANNER_DATA_DIR` 可指定自己的私有目录，MCP、登录和同步命令必须使用同一数据源。

在另一个终端执行 `npm run open` 可用短时一次性链接登录本机服务。手动登录可运行 `node server/credentials.mjs password`，只在本机使用输出的随机口令，不要附在公开问题或配置中。

| 配置 | 作用 |
| --- | --- |
| `HOST`、`PORT` | 默认 `127.0.0.1:4173` |
| `PLANNER_DATA_DIR` | 自己的私有持久化数据目录 |
| `PLANNER_PUBLIC_ORIGIN` | 自己的精确 HTTPS origin，例如 `https://planner.example.com`；代理保留 Host，公开会话使用 Secure cookie |
| `PLANNER_PASSWORD` | 可选覆盖网页登录口令 |
| `PLANNER_TOKEN` | 可选覆盖 Agent 写入令牌 |
| `PLANNER_WIDGET_TOKEN` | 可选覆盖组件只读令牌 |
| `PLANNER_NOTIFICATIONS` | `off` 关闭 Mac 通知；其他平台不提供该系统送达通道 |

默认三种凭据分别随机生成，不要求填写共享示例值。可在本机用 `node server/credentials.mjs token` 或 `widget-token` 取得自己的相应令牌。REST Agent 使用 Authorization Bearer 头；组件令牌只能读取受限资源。设置自定义环境凭据时，也应给相应适配器提供一致的私有环境，不能依赖未更新的文件值。

`.env` 不会被 `npm start` 自动加载；可显式使用 `node --env-file=.env server/index.mjs`。公开部署、目录和备份见[多终端](../docs/MULTI-DEVICE.md)、[安全](../docs/SECURITY.md)、[备份](../docs/BACKUP-RECOVERY.md)。不要让多个独立实例同时操作同一数据目录。

## REST 接口

所有业务地址以 `/api/v1` 开头。数组直接返回 JSON 数组，创建与更新返回对象，错误返回 `{code,error,details?}`。

| 方法与路径 | 用法 |
|---|---|
| GET /session | 查询本次请求的登录状态 |
| GET /workspace | 同一事务读取 tasks、events、settings 及 revision、updatedAt。网页会话／Agent／只读小组件可读。 |
| GET /sync-status | 网页会话／Agent 查询最近导出版本、时间及脱敏错误；手机与主屏阶段无回执时始终 unknown。小组件凭据无权读取。 |
| GET /context | 网页会话或 Agent 读取服务端时刻、工作台时区及提醒服务的实际运行状态。小组件凭据无权读取。 |
| POST /capture/resolve | 网页会话或 Agent 只读校验截图／转述中提取的结构化候选，返回日期依据、规范化时间及澄清问题；不接收图片，不保存记录。小组件凭据无权调用。 |
| POST /login、/logout | 登录传入 JSON 对象 password 字段，退出清除当前会话 |
| GET、POST /tasks | 查询列表或创建。支持 q、project、status 查询条件 |
| GET、PATCH、DELETE /tasks/:id | 读取、更新、删除单项。删除后，已有时间块保留为独立日程 |
| POST /tasks/reorder | ids 字段提供当前全部任务的有序 ID 数组 |
| GET、POST /events | 查询或创建日程。from、to 为可选带时区时间，返回与查询区间重叠的记录，taskId 可按关联任务筛选 |
| GET、PATCH、DELETE /events/:id | 读取、更新、删除单条日程 |
| POST /events/with-task | 传入新 task 和 event，服务在一个事务里保存任务和第一个关联日程，返回两个对象。失败则同时回滚。 |
| POST /conflicts | startAt、endAt 和可选 excludeId。返回重叠日程数组，相邻的首尾边界允许同时存在 |
| GET /deadlines | 返回有截止时间的任务，按截止时间排序 |
| POST /schedule/preview | 提供 taskId、from、to，及可选分钟数、工作时间范围、时区，返回候选时间块和五分钟有效的 previewToken、previewExpiresAt。weekdaysOnly、spreadAcrossDays 默认为 false。 |
| POST /schedule/apply | 提交预览原始 events、previewToken、confirmed:true；同一身份，事务内复核预算、任务版本、时区、关联时段及冲突。过期或预算变化需重新预览。 |
| POST /events/batch | 独立的已确认多时段创建入口，events、confirmed:true；不代表自动排程预览，仍逐段校验冲突和整批回滚。 |
| GET、PATCH /settings | 查看或设置 urgentDays、timezone、theme |
| GET /logs | 查看最近 300 条操作记录，含来源、结果和时间 |
| GET /language、POST /language/parse | 查看模型解析配置状态，或传入 text 取得供用户核对的填写内容 |

任务最少提供 title。可选字段为 description、startAt、dueAt、priority、status、progress、estimateMinutes、reminderMinutes、startReminderMinutes、project、tags、sortOrder。优先级取 low、medium 或 high。状态取 todo、in_progress、completed 或 cancelled。任务完成时 progress 为 100。截止提醒 reminderMinutes 以分钟计，正数为截止之前，零为截止时，负数为逾期后。任务可同时设置计划开始提醒 startReminderMinutes，取 0–43200 的整数。0 表示开始时，null 表示关闭。清空 startAt 同时清除开始提醒。

日程提供 title、startAt、endAt，可选 taskId、description、reminderMinutes 和 allowConflict。时间字段传入带时区的 ISO 字符串，例如 `2030-03-08T09:30:00+08:00`，响应统一返回 UTC。冲突时返回 HTTP 409 和重叠的记录；经用户确认可在单次请求传入 allowConflict 为 true。小组件令牌仅支持读取任务、日程、截止与偏好列表。

写入方可设置 Idempotency-Key。相同操作与相同身份、键、参数的重试返回原结果。重复使用相同键执行其他操作返回 HTTP 409。读取单项时记录 ETag，更新或删除时以 If-Match 传回该值可以防止覆盖后来修改的版本，发生冲突时返回 412。Agent 可设置 X-Planner-Client 描述操作来源。

成功业务写入另返回 `X-Workspace-Revision` 和 `X-Workspace-UpdatedAt`，原 JSON 形状不变。revision 在同一事务内随任务／日程／设置的行变化单调增加，不保证每次事务只加一；事务回滚、幂等重放、预览和认证不会推进。`get_context` 也返回版本与脱敏同步状态。导出版本不能被迟到的旧快照覆盖；旧版摘要无版本时保持未知，不冒充已核对。已导出当前版本后某次重试失败，保留已导出的事实，最近错误另查。没有本机导出配置或回执时，`export.enabled` 为 `null`、`export.state` 为 `unknown`；远程服务不能据此断言另一台 Mac 已关闭同步。只有明确的本机关闭配置才返回 `false`／`disabled`。schema 3 是新增元数据与触发器，不修改已有个人事项。

## 截图／转述候选校验

MCP `resolve_capture` 调用同一 `POST /api/v1/capture/resolve`。它是经过鉴权的只读检查：由 WorkBuddy 的视觉模型先读图，只传必要结构化事实；后端不接收图片、整段聊天或模型指令，不调用视觉服务，也不创建草稿或业务记录。未登录／令牌无效会拒绝，小组件只读令牌也无权调用。

请求的 `intent` 为 `create_event`、`create_task`、`create_reminder` 或 `update_event`。`candidates` 包含 1–20 项；每项需要 `title`，可包含 `dateExpressions`、`startTime`、`endTime`、`durationMinutes`、`dueDateExpressions`、`dueTime`、`confirmation` 与 `updateReference`。日期表达保留原文；钟点使用 24 小时制 `HH:mm`，夏令时重复时刻可加明确偏移，例如 `01:30-04:00`。`confirmation` 的 `confirmed`／`tentative`／`unknown` 表示图中安排是否确定，**不是用户写入授权**。

可选 `source` 提供日期依据：

| 字段 | 含义 |
| --- | --- |
| `messageAt` | 相关原消息的完整日期或带 UTC 偏移的时间点 |
| `userProvidedAt` | 用户明确补充的原消息日期或时间点 |
| `capturedAt` | 有可靠来源的截图日期或时间点；不能用下载／修改文件时间猜测 |
| `messageDateLabel` | 图内消息日期标签，仅限“今天”“昨天”“前天”，须配合可靠 `capturedAt` 还原消息日 |
| `receivedDayConfirmed` | 仅当用户明确确认聊天发生在当前接收日时设为 `true`；默认不能以上传日解释正文相对日期 |

日期依据可用 `YYYY-MM-DD`，时间点须为带 `Z` 或 `±HH:mm` 的 ISO 字符串。服务端自行提供接收时刻与工作台时区，请求不能覆盖它们。以下是合成示例：

```json
{
  "intent": "create_event",
  "source": { "messageAt": "2035-01-08" },
  "candidates": [{
    "title": "讨论方案",
    "dateExpressions": ["明天"],
    "startTime": "14:00",
    "endTime": "15:00",
    "confirmation": "confirmed"
  }]
}
```

正常检查返回 HTTP 200，顶层含 `status`（`ready` 或 `needs_clarification`）、`timezone`、`basis`、`candidates`、`questions` 和 `reasons`。每个候选含自己的状态及 `normalized`；完整时间规范化为 UTC。上例在 `Asia/Shanghai` 工作台中得到 2035 年 1 月 9 日 14:00–15:00 的时段。非法字段或结构返回 HTTP 400、`code: INVALID_CAPTURE`。

相对日期缺消息日、日期冲突、缺日程结束时间／时长、未确定事项和歧义时刻会返回澄清问题，不默认补时长。任务的 `durationMinutes` 只转为 `estimateMinutes`，不创建工作时段；截止日期还需明确截止钟点。已有过去时间保留原日期，不自动移到未来。`updateReference` 只帮助查找原事项，不能代替记录 ID／版本。

`ready` 不表示已保存，也不证明用户意图、已有重复记录和日程冲突均已核对。Agent 澄清必要问题并复检后，仍须走普通写入接口、沿用原 ID 更新，并在成功后读回。详见 [WorkBuddy 截图流程](../docs/WORKBUDDY.md#发聊天截图直接记日程)和[验证边界](../docs/VERIFICATION.md)。

## 批量删除与改期

批量操作先预览，再把原请求设为 confirmed=true 并附上刚收到的 previewToken。提交时数据库重新核对每一条记录的版本、关联和日程冲突。一个事项发生变化，整批保留原状。成功提交支持 Idempotency-Key 重试。

- POST /api/v1/batch/delete。items 每项含 type（task 或 event）、id 与 version。预览显示选定记录，以及删除任务时会解除关联但保留下来的日程 detachedEvents。
- POST /api/v1/batch/reschedule。items 每项含日程 id、version、startAt 与 endAt。预览显示拟改期日程。校验使用所有拟调整后的时间，支持两条日程交换时段。
