# 在 WorkBuddy 中管理日程

WorkBuddy 通过本机 MCP 连接器访问你自己的日程服务。网页、Agent 和已配置的手机入口使用同一份数据库。无需在技能里粘贴密码或令牌。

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
