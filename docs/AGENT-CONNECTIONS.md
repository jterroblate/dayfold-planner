# Agent 与 MCP 接入

优先使用 [WorkBuddy 指南](WORKBUDDY.md)。本项目提供标准 MCP stdio 与 Streamable HTTP，不要求 Agent 直接读取或改写 SQLite。

## 本地 stdio

先在项目目录启动自己的网页服务，再使用 `node mcp/stdio.mjs` 作为 MCP command／args。服务和适配器默认使用项目根目录的 `.planner/`；使用自定义数据目录时，应为客户端显式配置同一 `PLANNER_DATA_DIR`，或使用 WorkBuddy 安装器生成的配置。

| 环境变量 | 用途 |
| --- | --- |
| `PLANNER_DATA_DIR` | 本机服务的数据目录；适配器在默认回环 API 下从该目录读取 Agent 凭据 |
| `PLANNER_API_URL` | 业务 API 的完整地址；默认 `http://127.0.0.1:4173/api/v1` |
| `PLANNER_TOKEN` | 连接另一主服务或自定义 API 地址时，在私有客户端环境中提供写入令牌 |
| `PLANNER_CLIENT_NAME` | 可选审计来源标签，限简单字符 |

默认回环地址以外的自定义地址不自动读取本机凭据。更换端口或数据目录时，应同时更新服务与客户端环境。不要在共享的 MCP 配置示例中填入真实令牌。

## 远程 HTTP

自己的 HTTPS 服务可在 `/mcp` 接收 MCP HTTP POST，请求需要 `Authorization: Bearer` 加自己的 Agent 令牌。反向代理须转发该路径、保留 Host 与 Authorization，并符合服务器配置的公开 origin。浏览器会话和只读组件令牌不能用来调用写入 MCP。

不同客户端对远程 MCP、请求头与信任的支持不同。WorkBuddy 的具体 UI 配置以自己的版本为准；本地 stdio 适配器也能转向远程业务 API。项目不安装外部客户端、不自动同意信任，也不包含模型服务账号。

## 工具行为

先 `get_context` 取得服务端时间与工作台时区，再查询／写入带偏移的时间。任务和日程分开；改期更新原记录，不创建副本。每次明确写入生成 `requestId`，同一未知结果重试保持原值。

排程使用 `preview_schedule`，核对具体时段后将原样候选和 token 交给 `apply_schedule`。发生冲突、预览过期或预算改变时重新预览。高影响批量删除／改期同样要先预览。

只有工具返回成功，才向用户确认保存。`get_context` 的同步阶段可能为 unknown；不能把主数据库成功与手机主屏已经刷新混为同一结果。Mac 通知仍受宿主运行和系统权限限制。

验证工具发现和实际调用后，还应在网页读回同一 ID。标准 SDK 测试不代表某个桌面客户端已经信任，也不代表它的模型自然语言调用成功。
