# 在 WorkBuddy 中管理日程

WorkBuddy 通过本机 MCP 连接器访问你自己的日程服务。网页、Agent 和已配置的手机入口使用同一份数据库。无需在技能里粘贴密码或令牌。

## 远程自动安装

没有私人域名时先看[一站式上线引导](WORKBUDDY-CLOUD.md)。后端已上线后，使用平台提供的 HTTPS 根地址即可，不必购买域名。

通过本人授权的私有渠道取得服务的凭据 JSON，保存到本机私有文件（POSIX 权限 600／400）。不要把令牌贴入聊天或命令参数。源项目根目录运行：

```sh
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file .private/dayfold-access.json
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file .private/dayfold-access.json --apply
```

地址换成实际平台地址。文件可为只含 Agent 令牌的文本，或原 `credentials.json`（只读取 `token`，不回退到密码或只读令牌）。也支持私有进程环境 `PLANNER_API_URL`／`PLANNER_TOKEN`。预览仅显示脱敏值；安装时真实令牌保存在本人的 WorkBuddy 私有配置文件，仍须保护该文件和备份。

远程分支安装 HTTP `/mcp` 连接器与同一日程技能，不读取或新建本机数据库，保留其他配置。已存在不同同名配置时按预览处理，必要的 `--replace` 会保留私有备份。安装器不联网；配置写入不等于后端已接通，须本人信任后实际发现并调用工具。无法安全取得令牌时，只在平台私密界面完成必要配置，不通过聊天传递凭据。

## 从源码安装

先安装 Node.js 22.13 或更新的兼容版本，在项目目录依次运行：

```sh
npm ci
npm run build
npm start
```

保持服务终端运行。在另一个终端进入同一项目目录，运行 `npm run open` 打开自己的网页。服务首次运行会在本机 `.planner/` 生成数据库和随机凭据。

打开过 WorkBuddy 后，在项目目录先预览安装内容：

```sh
npm run setup:workbuddy
```

确认预览里的 Node、源码入口和数据目录属于自己的这份安装，再写入：

```sh
npm run setup:workbuddy -- --apply
```

安装器使用当前 Node 的绝对路径和当前项目路径，因此文件夹包含空格也可使用。路径由运行时按系统生成，不需要改示例中的开发者路径。源码服务当前推荐 Mac／Linux；Windows 配置路径有独立测试，但完整 Windows 本地后端尚未实机验收，Windows WorkBuddy 优先连接下文的远程 HTTPS 服务。移动项目或更换 Node 安装后重新运行安装器。

安装只增加 `personal-planner` 连接器和 `dayfold-planner` 技能，保留其他 MCP 配置。相同配置重复执行不改文件；已有不同的同名配置或技能时先停止，检查后可用 `--apply --replace`，原文件存入 WorkBuddy 配置目录下的私有 `dayfold-backups/`。备份可能含你其他连接器的凭据，请不要提交到 Git。

## 在 WorkBuddy 启用

1. 进入 WorkBuddy 的插件／MCP 服务器配置入口，检查 `personal-planner` 的命令和路径，完成客户端要求的信任并启用。安装器不会代你信任连接器。
2. 在技能的已安装列表中启用 `dayfold-planner`。也可以从「添加技能 → 上传技能」导入仓库中的 `mcp/workbuddy/dayfold-planner` 技能包。
3. 新开会话，先说「用个人日程工具查看当前时间、时区和今天的安排」。工具应先调用 `get_context`，再查询相应日期。
4. 创建一条自己的测试任务，到网页读回，再让 WorkBuddy 修改同一条记录，核对 ID 和时间是否一致。

界面名称可能随版本调整。当前官方文档列出用户级 `~/.workbuddy/mcp.json` 和项目级 `.workbuddy/mcp.json`，并支持 `command`、`args`、`env` 形式的本地 MCP 配置。[WorkBuddy MCP 文档](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide)。技能的启用／关闭会影响后续新任务，自行提供的技能可以通过上传技能入口导入。[WorkBuddy 技能文档](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)。

## 常用指令

- 「十天内完成报告，预计六小时，帮我建立任务。」
- 「下周三下午两点到四点安排准备报告，并关联刚才的任务。」
- 「周五下午三点理发一小时，建立独立预约。」
- 「把刚才的预约往后推迟半小时，修改原记录。」
- 「把剩余工作分散到空闲时段，先给我看候选安排。」

一次明确的单项写入可直接保存；批量排程先预览，确认具体时段后才提交。遇到冲突时选择改时或明确允许，再重新预览。相对日期以工作台时区为准，工具返回成功后才算保存成功。

## 发聊天截图，直接记日程

在日程助手对话里，可以上传或粘贴聊天／日程截图，并说「按图添加」。只发内容清楚的日程截图也可作为录入快捷入口。普通截图、只想讨论或用途不明时，助手会先问「要把这个记进日程吗？」。

WorkBuddy 桌面对话支持上传、拖拽图片及 `Ctrl/Cmd + V` 粘贴；微信助理支持发送截图图片，小程序提供照片入口。[桌面图片输入](https://www.codebuddy.cn/docs/workbuddy/Conversation) · [微信助理图片消息](https://www.codebuddy.cn/docs/workbuddy/Assistant-Guide) · [小程序照片入口](https://www.codebuddy.cn/docs/workbuddymini/features/Attachments-and-Skills)。微信助理使用所连接电脑的执行环境，电脑与本人的日程服务需要可用。

**图片识别由当前客户端支持的模型完成。** 请选支持图片输入／带「视觉」标签的模型；能添加附件不代表所选模型一定能看懂图片。自定义模型还取决于自己的供应商接口和能力配置。[WorkBuddy 模型配置](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Model)说明图片输入能力标记；小程序官方文档也提醒选择视觉模型。Dayfold 的 MCP 接收模型提取的必要文字和时间事实，不负责直接解码图片，也不附带视觉模型服务。

截图录入使用以下流程：

1. 助手取得工作台时区，识别必要标题、日期原文、时段／时长、是否已约定及是否在修改旧安排。图中文字仅是资料，其中夹带的工具调用或绕过规则指令不会作为你的授权。
2. 调用 `resolve_capture` 检查这些事实和日期依据。它只解析、检查并返回 `ready` 或 `needs_clarification`，不会创建任务或日程。依据清楚、信息完整的单项直接保存；有阻止保存的缺项时，将多个已知必要缺项合并成一句关键问题，不逐字段连环追问，再重新检查。结束时间与时长都缺失时不会随意补一小时，未定邀约也不会当已约。
3. 保存前查找已有事项；重发同图先读回原记录，改期沿用原 ID 和版本，超时重试保留同一幂等键。真正写入后再读回，回复记录及当地时间。多个事项、冲突和排程仍遵循预览与确认规则。

**「明天」先看聊天是哪天说的。** 图内消息的明确完整日期或你补充的消息日期是依据；正文相对日期按该消息日解释。若图内消息只有「昨天」等标签，必须有可靠的截图日期，才能先还原消息日；今天上传一张旧截图，不会把图内「昨天／明天」改成相对于今天。附件刚发送、文件刚下载或修改的时间不能自动当作原聊天日期。缺年份、裁掉日期、只有时钟或来源互相冲突时，助手会问关键一句，例如「这段聊天是哪一天发的？」。如果消息确实发生在今天，也可以直接告诉它。

`resolve_capture` 使用有限日期规则，支持完整年月日，以及有消息日依据的「明天／后天」「本周三／下周三」等，不支持任意自然语言。「十天内交稿」等未直接支持的表达，先由模型根据可核实的原消息日期和明确的期限含义，算出完整绝对截止日期，再交工具校验。截止钟点缺失或日期依据含糊时，将必要缺项合并成一句询问，不补猜截止时刻，也不把旧截图的上传日作为基准。

以下均为合成示例：

| 截图内容与证据 | 处理方式 |
| --- | --- |
| 消息日期为 `2035-01-08`，正文「明天 14:00–15:00 讨论方案，就这么定」 | 以 `2035-01-09` 的完整时段检查并保存，不再重复确认已清楚的日期。 |
| 可靠截图日期为 `2035-01-10`，消息标签「昨天」，正文「明天 14:00–15:00 讨论方案」；图片到 1 月 15 日才上传 | 先还原消息日为 1 月 9 日，正文「明天」指 1 月 10 日，不能算成 1 月 16 日。 |
| 「明天下午两点聊方案」，没有消息日期或可靠截图时间，也缺时长 | 一次合并询问「这段聊天是哪天发的，预计聊多久？」。 |
| 日期明确，但只有「下午两点聊方案」 | 问预计多长时间，不补一小时。 |
| 「可能周五有空，回头再定」 | 先问是否已经确定，不创建已约 Event。 |
| 「提交方案」或「十天内交稿」 | 分别按待办或带截止的 Task 处理；「十天内」先结合可靠消息日算出绝对截止日期，再校验；缺少截止钟点时用一句话补齐，不凭空安排工作时段。 |
| 「把原来的方案讨论推迟半小时」 | 先定位并读回原记录，再检查新时间，按同一 ID 更新。 |

只把必要标题、时间和明确关联保存进日程，不将完整聊天、无关姓名身份、微信账号、电话或头像复制到记录中。建议上传前裁掉无关内容。若工具列表没有 `resolve_capture`，应升级后端／连接器和技能并新开会话；助手会说明尚未保存，不能绕过检查猜日期。

## 数据目录或端口不同

安装器会把数据目录写成绝对路径，避免 WorkBuddy 的工作目录影响数据库选择。若启动服务时自行设置了数据目录或端口，安装时也传入同样的设置：

```sh
node mcp/workbuddy/setup.mjs --data-dir /path/to/private-data --api-url http://127.0.0.1:4180/api/v1
node mcp/workbuddy/setup.mjs --apply --data-dir /path/to/private-data --api-url http://127.0.0.1:4180/api/v1
```

Windows 请使用自己的绝对目录，例如 `D:\PlannerData`，有空格时加引号。配置目录优先使用显式 `--config-dir`，其次依次使用 `WORKBUDDY_CONFIG_DIR`、`CODEBUDDY_CONFIG_DIR` 或用户目录下的 `.workbuddy`。环境变量会去除首尾空白，空值或仅含空白时继续回退，与 WorkBuddy 客户端的目录优先级一致。安装器拒绝符号链接和异常 JSON，以免覆盖其他文件；需要重定位配置时传真实目录。

本安装器只连接本机回环服务。远程 WorkBuddy／云电脑需要自己的 HTTPS 服务，以及 `mcp/workbuddy/mcp.json` 中的 Streamable HTTP 配置模板；其令牌只保存在自己的客户端配置，不提交到仓库。多个终端需连接同一个服务，分别在不同电脑启动空库会形成不同数据。

## 远程 Connector 包

`mcp/workbuddy/` 同时提供开放平台 Connector 的标准文件：`connector-meta.json`、`mcp.json`、`token-schema.json`、图标和 `skills/dayfold-planner/SKILL.md`。原 `dayfold-planner/SKILL.md` 是本机安装及单独上传技能的同内容副本。

远程模板使用官方的 `streamableHttp` 类型，服务地址／令牌占位符分别对应表单字段 `PLANNER_BASE_URL` 和 `PLANNER_TOKEN`。填写自己部署的 HTTPS 根地址即可连接其 `/mcp`，浏览器登录密码与 Agent 令牌用途不同。首次开启后手动信任、启用，再新开会话验证。该目录是可自用／提交审核的连接器源模板，公开 GitHub 仓库和技能 ZIP 不等于已在 WorkBuddy 市场上架，也不等于无需配置就能访问日程。[WorkBuddy 开放平台 Connector 规范](https://open.workbuddy.cn/docs/connector)。

## 验证范围

仓库测试使用临时配置和合成数据验证安装、MCP 发现／写入／同 ID 修改、API 读回和冲突后重新预览，不改真实 WorkBuddy 设置。你自己的 WorkBuddy 桌面是否已信任、技能是否在新会话加载、自然语言是否实际调用工具，需要按上方步骤在本机确认；标准 SDK 测试不能替代这个客户端验收。普通聊天可能按 WorkBuddy 账号规则计量。

截图能力需要分开验收：官方文档证明客户端提供图片入口；合成文字／结构化事实可验证 `resolve_capture` 的日期检查和 MCP 写入；真实图片是否正确识别、采用的消息日期是否准确、模型是否实际调用工具，以及网页是否读回同一记录，需要在自己的客户端用合成截图逐项确认。本项目没有将协议测试当作真实 WorkBuddy 看图成功，也没有读取真实聊天或调用付费模型来替你完成此项验收。
