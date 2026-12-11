# Dayfold · 时序

把网页、Agent 和桌面／手机小组件连到自己的日程数据。Dayfold 是一个单用户、自托管的个人日程助手：在网页或 WorkBuddy 录入任务、安排时段、追踪截止，所有入口通过同一服务读写同一份数据库。

**第一次使用：从 [新手指南](docs/BEGINNER-GUIDE.md) 开始。** 复制部署提示词给 WorkBuddy，或单独按图解添加 iPhone 组件；安装、权限和连接器信任由你亲自确认。

- **网页**：任务、五日／七日总览、日历、截止看板与中文快捷录入，适配桌面和手机。
- **WorkBuddy 与其他 Agent**：标准 MCP 工具，以及 WorkBuddy 日程技能；可查询、创建、改期、完成和预览排程。WorkBuddy 视觉模型可提取截图中的安排，再由只读工具检查日期与缺项。
- **Mac**：可自行构建菜单栏应用和桌面 WidgetKit 小组件，使用本机系统通知。
- **iPhone**：Scriptable 主屏组件通过自己的 iCloud 读取摘要；另提供需自行签名的原生 iOS 工程。

Task 是要完成的工作，Event 是有起止时间的安排，可以独立存在或关联任务。Deadline 是任务的截止视图；工作完成度与时间剩余比例分别显示。项目目前不提供多人账户、托管账号、外部日历双向同步或保证即时的小组件刷新。

## 不买域名，一段话交给 WorkBuddy

希望电脑、手机都能访问时，先走[一站式上线引导](docs/WORKBUDDY-CLOUD.md)。复制下面整段给自己的 WorkBuddy：

```text
请按 https://github.com/jterroblate/dayfold-planner 的 README.md 和 docs/WORKBUDDY-CLOUD.md，帮我把时序日程助手部署为只有我本人凭口令能读写的在线应用。我没有私人域名，请使用平台提供的 HTTPS 网址。优先核实 WorkBuddy 网站应用能否承载完整后端和持久数据；不兼容时使用仓库提供的无域名部署模板，不让我自己改代码。保留已有服务和数据；平台登录、收费资源及连接器信任由我确认。请自动接通 WorkBuddy，验证匿名访问被拒绝、网页登录和 Agent 读回正常，并在我同意测试写入后验证重启不丢数据。未实际完成的阶段明确说明，不交付仅有前端的演示页。
```

私人域名是可选项。平台网址可以显示登录页，任务、日程和 MCP 则由后端鉴权。当前内置后端使用 Node.js／SQLite，WorkBuddy 的轻量 HTML 发布不能代替它；网站应用的实际运行能力须先核验。仓库另有 [Render Blueprint](render.yaml) 备用，已预设平台网址、单实例与持久盘，涉及使用者自己的云账户和付费资源，本轮未执行实际云部署。支持的入口、凭据保护、验收与停止方式都在[引导](docs/WORKBUDDY-CLOUD.md)中。

## 下载与选择

从 [GitHub 最新发布](https://github.com/jterroblate/dayfold-planner/releases/latest) 获取源码、Connector、独立 Skill 包及校验和：

| 发布包 | 如何使用 |
| --- | --- |
| `dayfold-planner-source.zip` | 整套网页、后端、Agent 与组件源码；解压后按下方步骤运行，或按 [部署指南](docs/DEPLOYMENT.md) 建立自己的 HTTPS 主服务。 |
| `dayfold-workbuddy-connector.zip` | WorkBuddy 远程连接器源包，内含配置表单和技能；按 [WorkBuddy 指南](docs/WORKBUDDY.md) 配置自己服务的 HTTPS 地址及 Agent 令牌。 |
| `dayfold-workbuddy-skill.zip` | 仅日程操作技能，导入 WorkBuddy 的技能入口；还必须另行运行后端并配置 MCP 连接器。 |

**Windows 和没有域名的用户可先让 WorkBuddy 按上方引导建立自己的 HTTPS 主服务**，再自动配置远程连接器。平台可能要求账户、额度或费用确认。本地 Windows 后端尚未实机验收；仅下载技能或连接器不会自动创建数据库、启动服务或取得托管账号。

## 先在自己的电脑运行

需要支持内置 `node:sqlite` 的 **Node.js 22.13+** 和 npm。源码服务与 Agent 接入不依赖 Mac 应用。macOS 是本轮验证环境；其他平台的浏览器、文件权限和进程行为需在目标设备验证。Mac 通知、桌面扩展、iCloud 导出和应用打包属于平台功能。

在下载或克隆后的项目目录运行：

```sh
npm ci
npm run build
npm start
```

保持该终端运行，再开一个终端，进入同一项目目录：

```sh
npm run open
```

服务默认位于 `http://127.0.0.1:4173`。`npm run open` 使用短时一次性链接打开自己的工作台。若需手动登录，在本机执行 `node server/credentials.mjs password`，使用输出的随机口令。没有统一的默认密码。

首次进入网页后，请在设置中确认工作台时区。云服务器可能默认使用 UTC；网页和 WorkBuddy 的“今天”“明天”都按这项设置解释。

首次启动会在项目的 `.planner/` 创建自己的数据库和三种不同凭据。可用 `PLANNER_DATA_DIR` 指定私有数据目录；服务、Agent、登录命令与同步辅助进程必须使用同一目录。不要把数据目录作为项目源码提交。

`.env.example` 是可选配置参考，`npm start` 不会自动加载 `.env`。需要使用该文件时，复制后执行 `node --env-file=.env server/index.mjs`；其他终端也要使用一致的进程环境。默认配置无需创建 `.env`。

## 接入 WorkBuddy

已经上线的服务可直接自动接入，无需在电脑另开数据库：

```sh
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file .private/dayfold-access.json
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file .private/dayfold-access.json --apply
```

地址换成平台实际分配的 HTTPS 地址；文件从本人服务通过受授权私有渠道取得，包含 Agent `token`。安装器不打印令牌，配置仅保存到本机私有 WorkBuddy 文件，仍需本人信任连接器。[远程自动安装](docs/WORKBUDDY.md#远程自动安装)

先按上面步骤启动网页服务，然后在项目目录执行：

```sh
npm run setup:workbuddy
npm run setup:workbuddy -- --apply
```

第一条先预览配置；第二条明确写入自己的用户配置并安装日程技能。安装器保留其他 MCP 连接器，已有配置的处理和可选参数见 [WorkBuddy 指南](docs/WORKBUDDY.md)。它不会代替用户信任连接器；请在 WorkBuddy 中核对并启用 `personal-planner`，再开新会话。

可试着说：

- “查看今天和明天的安排。”
- “十天内完成项目资料，预计六小时。”
- “明天下午两点到三点安排讨论，提前十分钟提醒。”
- “把刚才的讨论改到下午四点。”
- “给这个任务找两个空档，先让我看方案。”
- 发送聊天／日程截图，说“按图添加”。

Agent 会先读工作台时区；明确的单项写入可直接执行，批量排程先预览并确认。遇到冲突应重新选择，修改已有安排沿用原 ID。只有后端成功返回才表示保存成功。WorkBuddy 的模型服务、账户额度和连接器信任由使用者自己的客户端管理。

截图需要当前 WorkBuddy 模型支持图片输入。`resolve_capture` 只接收模型提取的必要事实，不接收图片、不保存记录；“明天”按原消息日期或有依据的截图日期解释，不能直接按上传日计算。缺日期、缺日程时长、尚未确定的邀约会先澄清，再走正常写入与读回。具体示例及验证边界见 [WorkBuddy 截图录入](docs/WORKBUDDY.md#发聊天截图直接记日程)。

其他支持 MCP 的 Agent 可使用本地 stdio 或受鉴权的 HTTP 入口，见 [通用接入](docs/AGENT-CONNECTIONS.md)。

## 多终端使用

每位使用者部署自己的服务和数据库。同一个人的电脑、手机网页和 Agent 应连接同一主服务，避免各开一份本地数据库后误以为会自动合并。

| 入口 | 数据路径 | 需要什么 |
| --- | --- | --- |
| 本机网页与 WorkBuddy | 本机 Node 服务 | 保持服务运行，Agent 使用自己的凭据 |
| 其他电脑／手机网页 | 自己的 HTTPS 服务 | 反向代理、域名与相应登录配置 |
| Mac 桌面小组件 | Mac 应用的本机只读接口 | 自行构建应用，并在系统图库配对 |
| iPhone Scriptable | Mac 从自己的主服务读取摘要 → 自己的 iCloud → 手机 | 同一 Apple 账户的 iCloud Drive、Scriptable、运行中的 Mac 桥接进程 |
| 原生 iOS 工程 | HTTPS 服务或同网段配对入口 | 完整 Xcode、自行签名与真机验证 |

[多终端部署](docs/MULTI-DEVICE.md)说明两种部署方式及数据位置，[HTTPS／Docker 部署](docs/DEPLOYMENT.md)提供自托管模板；[Scriptable 步骤](docs/IPHONE-SCRIPTABLE.md)说明手机添加组件。网页保存、Mac 导出、手机收到和主屏重绘是不同阶段，iCloud 与系统调度可能造成延迟。Mac 离线时，由它托管的网页和写入也不可用。

## 构建 Mac 应用

在 Mac 安装 Xcode Command Line Tools，并使用含 Node `LICENSE` 文件的 Node 发行目录后执行：

```sh
npm run package:mac
```

生成 `release/个人日程助手.app` 和对应 ZIP。公开发布提供源码、WorkBuddy 连接器与技能包；Mac 二进制请在自己的环境构建。构建遵循当前 Mac／Node 架构，默认本机临时签名，不是经过 Apple 公证的分发包。[Mac 组件步骤](desktop/widget/README.md) · [iOS 工程](apple/README.md)

## 配置、备份与安全

默认只监听本机回环地址。跨网络访问需要自己的 HTTPS 部署；不要把数据库、登录口令、Agent 令牌、只读令牌或 SSH 文件放进公开仓库。Agent 令牌可以写入；小组件令牌只允许受限读取。详见 [配置与 REST API](server/README.md)、[安全说明](docs/SECURITY.md)和[受控备份／隔离恢复](docs/BACKUP-RECOVERY.md)。

可选 AI 解析仅在配置模型并主动选择解析时使用相应服务；普通网页录入和 MCP 不要求配置额外 AI API。通知目前由运行中的 macOS 主机投递，手机系统推送属于后续能力。

## 验证

```sh
npm run build
npm test
npm run test:scriptable
npm run test:browser
```

浏览器测试需要本机 Chrome；`CHROME_PATH` 可指定可执行文件。测试使用合成数据与临时目录，不应指向自己的实际数据。平台要求及真机验证边界见 [验证方法](docs/VERIFICATION.md)。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `src/` | React、TypeScript 网页 |
| `server/`、`planning/` | SQLite、鉴权、排程、通知与共享业务规则 |
| `mcp/` | MCP 传输、工具及 WorkBuddy 技能／安装器 |
| `apple/`、`desktop/` | Scriptable、原生 iOS 与 Mac 组件源码 |
| `phone-web/` | 可选手机网页入口与安全转发 |
| `tests/` | 后端、数据库、MCP 和浏览器集成测试 |

[产品范围](PRD.md) · [架构](ARCHITECTURE.md) · [开发约定](AGENTS.md) · [参与贡献](CONTRIBUTING.md) · [变更记录](CHANGELOG.md)

## 许可证

以 [MIT License](LICENSE) 开源。每位使用者保留并管理自己的日程数据、凭据和部署环境。
