# 自己部署与多终端访问

每个人部署自己的单用户实例。网页、WorkBuddy 与其它 Agent 连接同一个服务和数据目录；不要把多个独立 SQLite 库当作自动同步。

## Docker 本机启动

需要 Docker 与 Compose 插件，在克隆目录执行：

```sh
docker compose up -d --build
docker compose exec planner node server/credentials.mjs password
```

打开 `http://127.0.0.1:4173`。第二条命令只在你自己的终端显示随机登录口令，不要将输出贴进 issue 或提交到仓库。`planner-data` 卷内的 `data/` 保存任务、日程与个人凭据，同级保留进程租约；应用以非 root 用户运行。端口默认只映射回环；用 `DAYFOLD_PORT` 改主机端口。升级前先停服务并备份整个数据卷。`docker compose down` 保留卷；删除卷会删除自己的数据。

## 通过自己的域名使用 HTTPS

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
