# 在多终端使用同一份日程

Dayfold 的一致性来自单一主服务。先决定数据库由哪台主机保存，再让网页和各 Agent 连接它。不同电脑各运行一个默认安装，会形成独立数据库；本项目不会自动合并它们。

## 方式一：电脑作为主机

在电脑按 [README](../README.md) 启动服务，本机 WorkBuddy 使用 stdio。保持主机和服务运行；关闭浏览器不会停止服务，关闭启动服务的终端会停止它。

Mac 用户可自行构建菜单栏应用，使用原生桌面组件与系统通知。应用与源码版默认使用不同的数据目录；若要切换宿主，应先停服、备份，再明确指定数据目录，不能同时用两个实例操作同一目录。

iPhone Scriptable 读取 Mac 导出的 iCloud 摘要，步骤见 [Scriptable](IPHONE-SCRIPTABLE.md)。这条路径提供组件展示；手机网页编辑需要另外配置一个自己可达的 HTTPS 入口，不会因 iCloud 开启而自动出现。

## 方式二：自己的 HTTPS 主服务

可使用仓库的 `Dockerfile`、`compose.yaml` 与 [部署指南](DEPLOYMENT.md)，或在自己管理的服务器安装源码与依赖，将 `PLANNER_DATA_DIR` 指向持久化私有目录。由进程管理器保持服务运行，在同一主机用反向代理终止 HTTPS，并保留原始 `Host`；主服务配置 `PLANNER_PUBLIC_ORIGIN=https://planner.example.com` 这样的精确 origin。

代理需要转发网页静态资源和 `/api/v1/`。需要远程 Agent 时另转发 `/mcp` 并保留 Authorization；该接口只接受 Agent 写入令牌。网页与 Agent 的令牌不应出现在公开 URL 或源码中。默认回环监听不应直接暴露为公网 HTTP。

手机和其他电脑打开自己的 HTTPS 地址登录。WorkBuddy 若仍使用本地 stdio，可让它的适配器通过 `PLANNER_API_URL` 连接这个主服务，并在私有客户端环境中配置相应令牌；详见 [Agent 接入](AGENT-CONNECTIONS.md)。不要再让本地 Agent 写入另一个默认数据库。

项目也包含 `phone-web/` 受限网页转发，适用于自己的 HTTPS 入口转回自己的电脑。高级配置示例：

```sh
node phone-web/configure.mjs --origin https://planner.example.com --host ssh.example.com --user planner-tunnel --port 22 --remote-port 44175 --identity /path/to/id_ed25519 --known-hosts /path/to/known_hosts
```

默认只预览和校验，不连接服务器。核对自己的服务器、密钥与指纹文件后，加 `--apply` 保存为关闭状态；随后在同一数据目录环境执行 `node phone-web/serve.mjs start`。应先由自己配置 SSH 受限账户、回环远程转发与 HTTPS 代理；没有这些条件，单独运行命令不会产生一个可用域名。关闭用 `node phone-web/serve.mjs disable`。项目不提供服务器、账号、密钥或域名。

## 小组件与保存结果

- 网页和 MCP 收到业务成功结果，表示主数据库已提交。
- Mac 摘要导出成功，表示主机已写入自己的同步目录。
- iCloud 将脚本／摘要传给手机需要时间。
- iOS／macOS 决定主屏何时重新运行和重绘；刷新入口不能保证云文件立即到达。

Scriptable 点击网页编辑依赖摘要中的编辑地址。Mac 导出进程可使用已启用的手机入口地址，或有效的 `PLANNER_PUBLIC_ORIGIN`。

如果数据库由远程服务器保存，Mac 桥接可显式设置 `PLANNER_WIDGET_API_URL=https://planner.example.com/api/v1` 和自己的 `PLANNER_WIDGET_TOKEN`，再运行 `npm run widget:sync -- --watch`。此时从远程中心服务只读获取摘要，不在 Mac 建立另一套任务数据库；Mac 本地仍保存自己的同步状态。设置 `PLANNER_PUBLIC_ORIGIN` 为中心网页地址，可让组件点击进入那里编辑。具体步骤见 [Scriptable](IPHONE-SCRIPTABLE.md)。

watch 是前台每约两分钟轮询，需保持 Mac、进程和 iCloud 在线，不是服务器向手机的即时推送；也不是整库双向镜像。首次部署应分别核对网页编辑、Agent 读回、远程摘要读取、Mac 导出和实际手机显示。远程 TLS、目标 iCloud 与真机行为需自行验收。

## 通知和离线条件

当前系统通知由运行中的 macOS 主机投递，需要用户允许通知。Linux／Windows 保留提醒规则但不提供 Mac 通知中心送达；没有内置手机系统推送。主机离线、服务关闭、Mac 休眠或网络不可达都会影响相应入口。

所有设备运行、文件权限、浏览器和模型客户端行为应在目标环境验证；仓库中的合成测试和布局模拟不代替这些实机操作。

## 远程桥接状态

Mac 桥接状态保存在该 Mac 的私有目录，中心服务不会将缺少本机状态当作“同步未开启”。网页此时显示摘要状态未知；在桥接 Mac 或 iPhone 核对实际导出／接收，手机和主屏状态仍分别确认。
