# iPhone Scriptable 主屏组件

这条路径由自己的 Mac 导出摘要到自己的 iCloud Drive，再由 iPhone 的 Scriptable 渲染；手机无需保存 Agent 写入令牌。需要 Mac 保持服务运行、同一 Apple 账户的 iCloud Drive，以及 iPhone 安装 Scriptable。

## 在手机初始化

1. 安装并打开 Scriptable，确认 iCloud Drive 已开启。
2. 新建一个脚本，命名为「初始化」，保存一次。可以只写 `Script.complete()`。
3. 等待自己的 Mac 出现 Scriptable 的 iCloud Documents 容器。不要手工新建一个同名普通文件夹来冒充它。

## 在 Mac 开启同步

使用自行构建的 Mac 应用时，从菜单栏选择“小组件 → 设置 iPhone 小组件…”，选择今日或七日范围。

源码用户先在 Mac 的项目目录启动服务，再开另一个终端进入同一目录执行：

```sh
node apple/scriptable/bridge.mjs enable-week
node apple/scriptable/bridge.mjs status
```

这两个命令与服务必须使用同一个 `PLANNER_DATA_DIR` 和端口环境。缺少手机初始化容器时，程序可先保存等待设置，不会伪造云盘目录。Mac 应用会定期重试；源码用户在容器就绪后执行：

```sh
node apple/scriptable/bridge.mjs sync
```

有效业务修改会触发已开启摘要的导出。无数据变化的周期补偿、睡眠恢复和 iCloud 实际传输需分别核对；源码命令不是持续运行的云盘守护进程。

## 从自己的远程中心服务同步

服务器保存数据库、Mac 仅桥接 iCloud 时，不必在 Mac 另启一个空的日程后端。先在服务器的私有环境取得组件只读令牌，再为 Mac 桥接进程设置：

| 环境变量 | 值 |
| --- | --- |
| `PLANNER_WIDGET_API_URL` | 自己的 HTTPS API，例如 `https://planner.example.com/api/v1` |
| `PLANNER_WIDGET_TOKEN` | 自己的组件只读令牌；只放在本机私有环境，不写进 URL、脚本或仓库 |
| `PLANNER_PUBLIC_ORIGIN` | 自己的网页地址，例如 `https://planner.example.com`，供组件点击编辑 |
| `PLANNER_DATA_DIR` | 可选的本机私有同步状态目录；不作为远程主库副本 |

在 Mac 的项目目录运行：

```sh
npm run widget:sync
npm run widget:sync -- --status
npm run widget:sync -- --watch
```

第一条选择七日范围并尝试一次导出，第二条查看状态，第三条前台持续检查，每约两分钟从自己的主服务只读获取摘要。没有真实 Scriptable iCloud 容器时显示等待；初始化后 watch 会继续重试。按 Control+C 停止本次前台进程，彻底关闭同步用 `npm run widget:sync -- --disable`。

使用私有环境文件时可显式执行 `node --env-file=.env.widget scripts/widget-sync.mjs --watch`。该文件可能包含真实令牌，不要提交或上传。远程地址必须是无内嵌凭据、查询或片段的 HTTPS `/api/v1` 地址，凭据不会跟随跳转或写入摘要。仅设置公开网页地址不会自动选择远程数据源，必须显式设置 API 与只读令牌。

本机回环服务也可使用同一 `widget:sync` 命令；此时不设置远程 API，使用自己本机服务的凭据与数据目录。无论哪种方式，保持 Mac 与同步进程运行，iCloud 和系统刷新时间仍另行决定。远程 TLS、iCloud 接收与真机显示需在自己的部署验收。

## 添加到主屏

1. 等自己的 Scriptable 中出现「时序日程」，打开运行一次。
2. 长按 iPhone 主屏空白区域，选择添加小组件，搜索 Scriptable，选择设备提供的尺寸。
3. 长按新组件编辑，脚本选「时序日程」。参数 `today` 显示日程，`deadline` 显示截止；也支持 `tomorrow`、`+0` 至 `+6` 和日期参数。
4. 可分别添加日程与截止两张卡片。收到新脚本后通常无需删除重建，运行脚本并回主屏刷新查看。

日程按尺寸分别排版：小号单日一至两项；中号五日速览；大号前两日并列、后三日简表；设备支持的竖向超大使用五个日期分区，横向超大使用五列。当前主屏日程不单独显示冗余总标题，日期范围在非小号的页脚。待确认内容较淡但保留状态文字。

组件页脚显示数据更新时间、缓存／离线或待同步状态。正常刷新请求最早约五分钟，实际调度由系统决定；右下角刷新优先使用运行时支持的原地动作，旧版可能打开 App。打开 App 直接运行时默认预览普通大号，主屏仍按该组件的实际尺寸运行。

## 点按与网页编辑

若已开启自己的 HTTPS 手机网页入口，或为 Mac 导出进程配置有效的 `PLANNER_PUBLIC_ORIGIN`，摘要可携带自己的编辑地址；点按相应日期进入网页登录修改。未配置可达的编辑地址时，组件可打开只读日期明细，不会自行变成编辑器。外出或蜂窝网络下编辑需要自己的可达 HTTPS 服务，见 [多终端](MULTI-DEVICE.md)。

## 关闭与隐私

```sh
node apple/scriptable/bridge.mjs disable
```

关闭同步会停止后续摘要发布，保留用户自己的其他 Scriptable 脚本。摘要包含必要日程标题、时间和状态，因此仍是个人数据；保护自己的 iCloud 账户，不要把摘要或手机本地缓存公开。

组件正确显示、脚本实际接收、点击命中和刷新延迟须用自己的 iPhone 验证；CSS 预览只检查建模的布局，不是原生截图。

## 从 v1.0.0 更新

停止旧桥接进程，更新源码后运行 `npm ci`、`npm run build`，再用原来的私有环境和数据目录重新启动 `npm run widget:sync -- --watch`。正常安装的「时序日程」脚本会通过自己的 iCloud 更新；在 iPhone 打开并运行一次后，再查看主屏。自行修改过的脚本会被保留，需要先合并新版读取与缓存校验，或将自定义脚本改名后重新安装。

v1.0.1 为摘要加入非秘密的来源标识和同步序号，手机会拒绝同一来源迟到的旧数据。切换 API 服务使用新的来源标识，较低的数据版本不会被旧服务版本压住。旧格式摘要仍兼容读取；收到新版摘要后，不再用迟到旧格式覆盖它。缩小范围、撤销网页编辑入口及关闭同步仍优先于旧缓存。

如果同一个 API 地址背后的数据库被重建或恢复到更早版本，先明确关闭再重新启用同步，以重置来源；重新启用仍使用同一私有配置目录。使用与桥接相同的私有环境运行 `npm run widget:sync -- --disable`，再运行 `npm run widget:sync -- --watch`；iCloud 文件夹必须恢复可用，才能完成旧文件清理与新发布者绑定。遇到待同步提示不要据此声称手机已经更新，须分别核对 Mac 导出、iCloud 接收与主屏显示。
