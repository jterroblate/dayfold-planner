# 没有私人域名：让 WorkBuddy 引导上线

**不需要先买域名。** 可以使用平台提供的 HTTPS 地址，让电脑网页、手机网页和 WorkBuddy 连接同一份日程。WorkBuddy 有「网站应用」发布能力，但当前 Dayfold 是带鉴权和 SQLite 的完整后端，不能只发布网页文件就算完成。

日常使用者只需把下面的文字交给 WorkBuddy，并亲自完成必要的平台登录、云服务／费用确认和连接器信任。运行环境检查、部署参数、连接器配置和验证交给 Agent。

## 复制给 WorkBuddy

```text
请把开源日程助手 Dayfold 部署成只有我本人能管理的在线应用：
https://github.com/jterroblate/dayfold-planner

我没有私人域名。请读 README.md、docs/WORKBUDDY-CLOUD.md 和 docs/WORKBUDDY.md，使用平台提供的 HTTPS 地址，不要求我买域名，也不要让我自行改源码或填写后端技术参数。

1. 先检查我是否已有这份项目、线上服务和数据。已有就沿用同一主服务与数据目录；不另开空库，不覆盖、迁移或上传我的已有数据，不把真实日程放进镜像、公开仓库或发布预览。
2. 优先检查我当前 WorkBuddy 的「网站应用」是否能运行本仓库完整后端：Node.js 22.13+ 与 node:sqlite、一个服务实例、适合 SQLite WAL 的持久化本地文件系统、根路径 HTTPS、同源网页与 /api/v1、能被我的远程客户端鉴权访问的 /mcp。提供平台实际配置或能力证据；不能把静态发布、临时预览、容器临时目录、NFS/CFS 或单纯云数据库开关当作这些能力。
3. 如果内置网站应用满足条件，沿用仓库实现部署，不现场重写业务、存储或认证。若不满足或无法证实，说明这个具体缺口，并引导我使用仓库已提供的 render.yaml Blueprint：平台生成 onrender.com 地址，单实例配持久盘。该方案需要我自己的 Render 账户且涉及付费计算／存储；先展示将创建的资源与平台价格页面，等我确认再创建，不选无持久盘的免费服务冒充长期可用。若我的网络或账户无法使用这个方案，明确停在这个缺口，不能交付一个只有前端的替代品。
4. 由你配置并启动完整服务。云端使用 npm run start:cloud；明确配置持久化根目录，并让数据库和同级进程租约都位于持久盘中。使用平台的精确 HTTPS 根地址：Render 可由 RENDER_EXTERNAL_URL 自动取得，其他平台设置 PLANNER_PUBLIC_ORIGIN。保留 Host、Origin 和 Authorization；不要通过放宽来源校验、增加任意跨域或关闭鉴权让演示通过。
5. 网页必须由服务端校验本人口令，没有公开注册入口。网址可以打开登录页，但匿名、错误口令、无令牌 API 和 MCP 都不能读写我的日程。首次启动在持久目录 data/credentials.json 中生成三种彼此隔离的随机凭据；口令由我在平台本人私有 Shell 查看，Agent 令牌与只读组件令牌分开。不把这些值写进网页代码、URL、聊天回复、GitHub、截图、构建日志或公开说明。
6. 通过我授权的私有渠道把原 credentials.json 保存为本机私有文件，再运行远程安装器预览并应用：npm run setup:workbuddy -- --api-url https://平台分配地址/api/v1 --token-file 私有凭据JSON文件；预览正确后对同一命令加 --apply。这里是连接云端服务，不启动或初始化另一份本机数据库。保留其他连接器；已有同名不同配置先告知，不直接替换。若当前平台不能安全导出令牌，只提示我在私有平台界面完成这一必要步骤，不让我把密钥发送到聊天。
7. 用私有凭据文件运行 npm run verify:deployment -- --url https://平台分配地址 --credentials-file 私有凭据JSON。默认不修改任务或日程，检查匿名拒绝、登录会话与真实 MCP 查询，并退出验证登录会话；不输出密钥、日程标题或完整响应。还要实际打开网页登录，核对工作台时区；只看到登录页、健康检查或工具列表不算完整接通。
8. 在我明确同意部署验收用的合成写入后，创建一条标明“部署验收”的测试任务，在手机网页／另一浏览器读回，再由 WorkBuddy 修改同一 ID 并读回。重启或重新部署后再次读回同一 ID，证明数据库与凭据保留；默认只读验证器不代替这一步。只处理明确的测试记录，不修改其他安排。没有执行的阶段按未验证说明。
9. 等后端成功返回并完成核对后，只交付：我的网页登录链接、本人如何登录、WorkBuddy 是否已实际调用工具、数据是否已验证持久化、云服务费用／额度和关闭方式，以及尚需我亲自操作的一步。不要把协议测试说成真实模型聊天成功。若我要 iPhone 桌面卡片，再按 docs/IPHONE-SCRIPTABLE.md 引导；手机网页本身不要求 Mac，Scriptable 路线仍需要 Mac 和自己的 iCloud。
```

平台首次登录、费用或云服务开启必须由使用者确认；这些不是复制提示词就能省略的权限步骤。已授权后，Agent 应继续完成对应配置，避免每个普通技术操作重复询问。

## 哪种「上线」适合本项目

| 入口 | 可用来做什么 | 本仓库的使用方式 |
| --- | --- | --- |
| WorkBuddy「网站应用」 | 官方提供平台链接、云数据库和身份认证能力 | 优先核验完整后端条件；目前没有预置 WorkBuddy 托管云数据库适配，不能直接声称原样兼容 |
| WorkBuddy「轻量发布」 | 分享 HTML／CSV 页面，发布链接提供只读查看 | 不能用来代替 Dayfold 的鉴权后端、数据库及远程 MCP |
| Render Blueprint | 运行 Node 网页服务，提供平台 HTTPS 地址和付费持久盘 | [render.yaml](../render.yaml) 是本仓库预配置的无私人域名备用方案；资源与账号由使用者管理 |
| 自己的服务器／域名 | 自行管理运行环境、反向代理及 HTTPS | 保留 [Docker／HTTPS 部署方法](DEPLOYMENT.md)，不是新用户的必备条件 |

WorkBuddy 官方文档证明「网站应用」能发布专属链接，并可添加云端数据和登录功能；它没有在该文档中承诺任意现有 Node.js／SQLite／MCP 项目均能直接导入运行。因此，能力检查通过前，不把发布链接当作 Dayfold 已上线。[网站应用官方说明](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/App-Publishing/Web-App)

## 只给本人使用的判断标准

浏览器能打开登录页是正常的；「私人」指的是日程数据和修改接口受到服务端保护。仅隐藏链接、在 JavaScript 中写死密码、前端遮罩或把真实日程打进 HTML 都不合格。

本仓库采用单用户口令、浏览器会话、Agent 写入令牌和组件只读令牌，不需要额外开放注册。首次启动会在持久根目录下的 `data/credentials.json` 生成随机凭据，之后沿用，不在模板中预置默认密码。本人可在 Render 的私有 Shell 使用下方命令查看自己的口令；先确认原凭据存在，避免从项目默认目录生成另一份凭据。不要将终端输出贴到聊天或公开资料。持有本人口令或有效令牌的人仍可获得对应访问权限，应保护并在泄露后更换凭据。若以后增加平台统一登录，还必须绑定明确所有者并验证数据权限；不能把“任何 WorkBuddy 用户都能注册”当作仅本人访问。

在平台本人私有 Shell 查看口令（由 Agent 引导，无需发送到聊天）：

```sh
test -n "$PLANNER_PERSISTENT_ROOT" &&
  test -f "$PLANNER_PERSISTENT_ROOT/data/credentials.json" &&
  PLANNER_DATA_DIR="$PLANNER_PERSISTENT_ROOT/data" node server/credentials.mjs password
```

如果原凭据文件不存在，先检查服务是否已启动并挂载正确持久盘，不运行命令另造凭据。平台私有 Shell 与服务启动进程可能不是同一环境，所以显式传入原数据目录；其他凭据操作也沿用该目录。

WorkBuddy 云服务的登录方式开关不会自动为页面增加登录功能；统一登录的首次访客可成为应用注册用户。仅打开该开关不足以证明私有化完成。[云服务官方说明](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/App-Publishing/Cloud-Services)

## 云端启动与接入命令

这些命令由 Agent 在所选平台和本机执行；普通使用者可直接使用上面的提示词。域名与文件名都是占位示例，不包含实际地址或凭据。

云端服务配置持久盘和精确来源后启动：

```sh
npm run start:cloud
```

`start:cloud` 会检查云端运行配置；Render 的根地址可取自 `RENDER_EXTERNAL_URL`，其他平台显式设置 `PLANNER_PUBLIC_ORIGIN=https://planner.example.com`。Render 模板将 `PLANNER_PERSISTENT_ROOT` 设为持久盘路径 `/var/data/dayfold`，并同时设置 `PLANNER_DATA_DIR=/var/data/dayfold/data`，使服务和平台私有 Shell 指向同一目录；进程租约也保留在此根内。`PLANNER_TIMEZONE=Asia/Shanghai` 只决定首次建库时区，已存在的设置仍保留。地址必须是精确的 HTTPS 根 origin，不能带用户名、口令、路径、查询或片段。持久化根目录必须明确配置；仅设置地址不会使临时目录变成持久盘。环境变量的实际约定以 [部署配置](DEPLOYMENT.md) 和启动器报错为准。

本机远程连接器先预览、再应用同一份配置：

```sh
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file /path/to/private-credentials.json
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file /path/to/private-credentials.json --apply
```

只读验证部署：

```sh
npm run verify:deployment -- --url https://planner.example.com --credentials-file /path/to/private-credentials.json
```

远程安装器的 `--token-file` 可以直接读取原凭据 JSON 中的 `token`，也接受纯 Agent 令牌文件；不需要把令牌手工粘贴进配置。验证器的 `--credentials-file` 读取原 JSON 的 `password`、`token`、`widgetToken` 字段。凭据 JSON 或令牌文件必须留在用户自己的私有目录，不提交版本控制、不随源代码上传；由 Agent 在 POSIX 系统设置本人所有、非符号链接的 `0600`／`0400` 文件权限，供工具读取。不要将秘密放进命令行参数、可分享 URL 或 shell 历史。默认验证器不创建、修改或删除任务／日程；它会建立并退出测试登录会话，因此不是零数据库写入。它不通过重启服务证明持久化；合成写入、重启读回、手机网络和真实 WorkBuddy 模型聊天是另行授权并记录的验收阶段。

## 技术边界与来源

- **SQLite 与云容器存储**：实例临时文件会在销毁后丢失。数据库、凭据及同级进程租约都应置于同一持久根目录，限制单实例，不使用自动扩容的多个写入节点。[CloudBase 临时存储说明](https://docs.cloudbase.net/en/run/deploy/configuring/storage/local)
- **CFS 不是本仓库已支持的持久盘**：CloudBase CFS 使用 NFS；SQLite 官方指出 WAL 不适用于网络文件系统。本项目不能靠挂载 CFS 或对象存储就宣称 SQLite 已安全持久化。使用云数据库需要另做共享存储层适配及事务、版本、幂等、冲突、认证回归，不能让每个使用者现场改一份。[CFS 官方说明](https://docs.cloudbase.net/run/deploy/configuring/storage/cfs) · [SQLite WAL 限制](https://sqlite.org/wal.html)
- **平台域名不同**：WorkBuddy 网站应用专属链接与 CloudBase 云托管／HTTP 默认域名不是同一份产品承诺。CloudBase 默认域名可能有有效期、访问提示或用途限制，不能把其规则直接套用到 WorkBuddy 发布链接，也不能把临时 Cloud Studio 预览当长期部署。[CloudBase 默认域名公告](https://cloud.tencent.com.cn/announce/detail/2119) · [WorkBuddy 部署方式说明](https://www.workbuddy.ai/docs/zh/ide/User-guide/deploy)
- **MCP 需实际连通**：平台支持 Docker 或网页不代表特定 `/mcp` 已鉴权可达。CloudBase 有独立的 MCP 容器部署教程，但不能由此推定本仓库 SQLite 的持久化已经解决。[官方 MCP 容器示例](https://docs.cloudbase.net/recipes/connect-ai-mcp-server-cloud-run)
- **Render 是备用服务，不是项目赠送资源**：平台提供默认 `onrender.com` 地址，持久盘需付费服务；本项目不承诺长期免费、不替使用者注册或批准扣费。[Render 平台地址](https://render.com/docs/environment-variables) · [Render 持久盘](https://render.com/docs/disks)
- **预览与停止**：网页登录可在系统浏览器或新标签页打开，内嵌预览受防嵌入策略限制时不放宽 CSP。云服务的暂停、磁盘保留及是否继续计费由平台规则决定；需要关闭时让 Agent 先说明资源和数据保留影响，再按已获授权的范围操作，不删除数据库来代替下线。

本轮提供部署准备、配置与合成验证，不声明真实 WorkBuddy 网站应用、Render 账户、公网域名或手机设备已经部署验收。当前版本的实际测试记录见 [验证范围](VERIFICATION.md)。
