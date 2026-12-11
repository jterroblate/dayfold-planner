# 自己部署与多终端访问

每个人部署自己的单用户实例。网页、WorkBuddy 与其它 Agent 连接同一个服务和数据目录；不要把多个独立 SQLite 库当作自动同步。

## 没有私人域名：优先让 WorkBuddy 引导

**域名不是必需品。** 直接把 [无私人域名的一站式部署提示词](WORKBUDDY-CLOUD.md#复制给-workbuddy) 交给 WorkBuddy：先检查内置「网站应用」是否能运行本仓库完整后端，不满足时使用预配置的 [Render Blueprint](../render.yaml) 备用方案，获得平台的 HTTPS 地址。使用者亲自完成平台登录、费用／云服务确认和连接器信任，其余技术配置交给 Agent。

WorkBuddy 轻量发布只分享网页；当前 Dayfold 还需要 Node.js 22.13+、单实例 SQLite 持久盘、服务端口令、业务 API 和远程 MCP。网站应用虽提供云数据库与认证，但本仓库尚无它的托管云数据库适配；不能只上传 `dist/`、开启云数据库或临时预览便声称整套部署完成。

## 平台 HTTPS 地址与 Render Blueprint

仓库根目录的 `render.yaml` 用于建立单个 Web 服务和持久盘，使用 Node 运行时和现有后端，不需要重写数据或业务层。Render 提供 `onrender.com` 地址，不要求自有域名；持久盘需要付费计算服务。新建资源前，Agent 必须展示平台当前资源／价格并取得使用者确认，不代替注册、登录、付款或批准升级。

| 配置项 | 要求 |
| --- | --- |
| 运行环境 | 使用模板指定的 Node.js 22.13+ 兼容运行时，一个服务实例 |
| 持久化 | 挂载 `/var/data/dayfold` 并设为 `PLANNER_PERSISTENT_ROOT`；模板同时指定 `PLANNER_DATA_DIR=/var/data/dayfold/data`，数据库／凭据和同级租约都在盘内；不能仅依赖容器临时目录 |
| 启动入口 | `npm run start:cloud`，明确配置持久化根目录 |
| HTTPS 来源 | Render 使用 `RENDER_EXTERNAL_URL`；其它平台设置精确 `PLANNER_PUBLIC_ORIGIN`，必须是 HTTPS 根 origin |
| 访问控制 | 保留服务端口令／会话、独立 Agent 令牌与只读令牌，不开放注册，不向静态资源写入秘密 |
| 平台网络 | 网页、`/api/v1` 与 `/mcp` 转发到同一实例，保留 Host／Origin／Authorization，勿改写用户 Origin |
| 凭据交付 | 首次启动自动生成持久目录下的随机凭据；本人在平台私有 Shell 查看口令，Agent 经授权私有渠道取得凭据文件，不在聊天或公开日志输出 |

Render 的 HTTPS 根地址可自动取得，Agent 不需要让使用者改源码或手抄域名。自定义平台使用 `PLANNER_PUBLIC_ORIGIN=https://planner.example.com` 这类精确地址；`planner.example.com` 仅是保留示例。不能传入子路径、查询、片段或内嵌凭据，也不通过接受任意 Host 来绕过部署错误。

部署后先运行默认只读检查，再完成实际网页登录和经授权的合成写入／重启读回：

```sh
npm run verify:deployment -- --url https://planner.example.com --credentials-file /path/to/private-credentials.json
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file /path/to/private-credentials.json
npm run setup:workbuddy -- --api-url https://planner.example.com/api/v1 --token-file /path/to/private-credentials.json --apply
```

`--token-file` 可复用原 `credentials.json`，安装器只提取 Agent 令牌；`--credentials-file` 使用同一文件的 `password`、`token`、`widgetToken`。私有文件不放进仓库或镜像；秘密不作为命令行参数传入。远程安装器连接这份云端主服务，不创建另一套本机数据库。它保留其他 MCP 配置，不能代替 WorkBuddy 本人的信任步骤。验证器不改任务／日程，但会建立并退出验证登录会话；它不重启或重建服务。健康检查、工具发现、真实调用、网页读回、重启持久化和模型聊天必须分别说明结果。

本次没有登录使用者的 Render／WorkBuddy 云服务账号，未创建云资源；本地或 CI 合成测试不能写成公网部署实测。平台能力与所需权限的完整核验流程见 [WorkBuddy 云端指南](WORKBUDDY-CLOUD.md)。[Render 默认地址](https://render.com/docs/environment-variables) · [持久盘与限制](https://render.com/docs/disks)

## Docker 本机启动

需要 Docker 与 Compose 插件，在克隆目录执行：

```sh
docker compose up -d --build
docker compose exec planner node server/credentials.mjs password
```

打开 `http://127.0.0.1:4173`。第二条命令只在你自己的终端显示随机登录口令，不要将输出贴进 issue 或提交到仓库。`planner-data` 卷内的 `data/` 保存任务、日程与个人凭据，同级保留进程租约；应用以非 root 用户运行。端口默认只映射回环；用 `DAYFOLD_PORT` 改主机端口。升级前先停服务并备份整个数据卷。`docker compose down` 保留卷；删除卷会删除自己的数据。

## 可选：通过自己的域名使用 HTTPS

让自己的域名解析到部署主机，并允许 80／443 入站。Windows PowerShell 可分别用 `$env:PLANNER_DOMAIN="你的域名"` 设置进程环境变量；下面是 POSIX shell 示例：

```sh
export PLANNER_DOMAIN=planner.example.com
docker compose -f compose.yaml -f compose.https.yaml up -d --build
```

`planner.example.com` 必须替换成自己的域名；项目不提供域名、证书账户或托管服务器。Caddy 为该域名管理 HTTPS，反代 Web、`/api/v1` 与 `/mcp` 到同一个实例。也可以在已有反代主机使用 [Nginx 模板](../deployment/nginx.conf)，并为应用设置精确的 `PLANNER_PUBLIC_ORIGIN=https://自己的域名`。保持 Host 和 Authorization 头，不能把用户的 Origin 改写成可信来源。

自己的浏览器在 HTTPS 登录，另一台电脑和手机访问相同地址。WorkBuddy 远程连接器地址为 `https://自己的域名/mcp`；在部署主机执行 `docker compose exec planner node server/credentials.mjs token` 取得本人的 Agent 令牌，按 [WorkBuddy 指南](WORKBUDDY.md) 填入本机连接器。小组件只读同步使用单独 `widget-token`，不要拿 Agent 写入令牌代替。

## 保留数据在 Mac 的可选 SSH 方式

需要自有 SSH 服务器、专用受限账号、已核验的 known_hosts、专用私钥和自己的 HTTPS 反向代理。该方案要求 Mac 保持运行；需要自行配置服务器权限，不能直接套用别人的机器或账户。

```sh
node phone-web/configure.mjs --origin https://planner.example.com --host ssh.example.com --user planner-tunnel --port 22 --remote-port 44175 --identity /path/to/id_ed25519 --known-hosts /path/to/known_hosts
```

默认只预览并校验，路径和域名都应替换为自己的。明确加 `--apply` 才保存本机配置，仍保持关闭；之后运行 `node phone-web/serve.mjs start`，`status` 检查或 `disable` 关闭。私钥仅留在私有本地文件，程序不会把它写入摘要。转发只绑定远端回环端口；服务器反代连接此端口，不把整个本机服务或 MCP 暴露出去。该手机专用入口接受浏览器会话，远程 Agent 应使用上面的中央主服务 `/mcp`。

## 实测范围

源码 Web／MCP／WorkBuddy 安装配置及浏览器集成使用临时数据验收。[Linux 容器 CI](https://github.com/jterroblate/dayfold-planner/actions/runs/48692123335/job/149669922183)已验证镜像构建、非 root 启动、健康检查、鉴权写入／读回与重建容器后的数据持久化；本机没有 Docker daemon，没有将 CI 结果记为本机运行。Compose 联合启动、反向代理、证书、DNS、远程 SSH、Windows、本人的 WorkBuddy 聊天及 iPhone 主屏仍需要按自己的设备实际验证。项目没有替使用者注册账户、开通收费服务器或执行任何公网部署。
