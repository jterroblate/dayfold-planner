# 新手指南：电脑管理，手机查看

不需要先购买私人域名。你需要一份自己的日程服务。电脑网页、WorkBuddy 和手机网页连接它；iPhone 主屏组件再通过自己的 Mac 与 iCloud 读取摘要。项目提供源码和接入工具，服务器、模型账户与域名由你自己管理。

## 推荐：没有域名，也能让 WorkBuddy 引导上线

跨设备使用先按[一站式上线引导](WORKBUDDY-CLOUD.md)。复制这一段即可，技术配置交给 WorkBuddy，平台登录、费用与信任由你本人确认：

```text
请按 https://github.com/jterroblate/dayfold-planner 的 docs/WORKBUDDY-CLOUD.md，帮我上线只有我本人凭口令能读写的时序日程助手。我没有私人域名，请用平台提供的 HTTPS 地址。先核验 WorkBuddy 网站应用能否运行完整后端和持久数据；需要备用方案时用仓库的现成模板，不让我自己改代码。保留我的已有数据，自动配置远程日程连接器并验证网页和 Agent 读回。账号登录、收费创建和连接器信任由我确认；未实际验证的能力请说明。
```

网址能打开登录页；没有口令或令牌的人不能读取日程。手机网页可直接访问同一地址；iPhone 桌面小组件仍按下方 Mac／iCloud 步骤添加。当前仓库提供完整后端的部署工具与模板，WorkBuddy 原生网站应用须先核验兼容性，本轮没有替任何使用者开通云账户或部署。

## 可选：只在自己的电脑运行


先安装并打开 WorkBuddy，新建对话，复制下面整段。它可以替你执行项目命令；软件安装、系统权限、账号登录和连接器信任仍由你亲自确认。

![电脑部署流程示意](https://github.com/jterroblate/dayfold-planner/releases/download/v1.0.2/dayfold-computer-guide.png)

*图为操作流程示意，不是真实客户端截图；界面名称可能随版本变化。*

```text
请帮我安装开源日程助手 Dayfold：
https://github.com/jterroblate/dayfold-planner

请先阅读仓库 README.md 和 docs/WORKBUDDY.md，按我的系统完成以下操作：

1. 检查我是否已有 Dayfold 服务、项目或数据目录。已有数据就沿用原服务和数据目录，不另开空库、不覆盖或迁移我的数据。没有项目时，将公开源码克隆到我可写的普通项目目录。
2. 检查 Git、Node.js 22.13+ 和 npm。缺软件或需要系统权限时告诉我如何安装，由我确认；不要自动授权、注册账户或购买服务。
3. macOS／Linux 本机可在项目目录依次运行 npm ci、npm run build、npm start，保持服务运行，再运行 npm run open 打开网页。默认地址 http://127.0.0.1:4173。若端口已占用，先查原因，不终止其他程序。Windows 优先按 docs/DEPLOYMENT.md 连接我自己的 HTTPS 主服务；若还没有部署主机和地址，先说明我需要选择的部署方式，不假装已完成跨设备连接。
4. 保留随机生成的个人凭据，只在本机私有文件使用。不要把口令或令牌贴到聊天、GitHub 或公开文件。请让我在网页确认工作台时区。
5. 本机服务正常后，先运行 npm run setup:workbuddy 预览；确认没有配置冲突后运行 npm run setup:workbuddy -- --apply。服务与安装器必须使用同一 PLANNER_DATA_DIR 和端口；保留我其他连接器。若已有不同的同名配置，先告诉我，不直接覆盖。远程 HTTPS 服务使用安装器的 --api-url 和 --token-file 分支，不启动第二份本机数据库。
6. 告诉我在 WorkBuddy 哪里亲自信任并启用 personal-planner、启用 dayfold-planner 技能，再开新会话。不要代我点击客户端授权或信任。
7. 接通后先 get_context 查询时区，再创建一条明确标注“安装测试”的合成任务，读回其 ID；修改同一条记录并在网页读回。验证成功后告诉我测试记录的位置，由我决定是否保留。不要改我的其他日程。

最后只告诉我：网页如何打开、服务如何保持运行／停止、WorkBuddy 是否已实际接通、还有什么需要我亲自操作。某项未验证请明确说明。需要外出访问时，再向我说明自己的 HTTPS 部署选项；不要自动开通收费资源。
```

电脑本机安装完成后，可新开对话说：“用个人日程工具查看当前时间、时区和今天的安排。”再试：“十天内完成项目资料，预计六小时。”到网页核对同一条记录。

**Windows 用户先完成自己的 HTTPS 主服务与远程连接器配置。** 仅导入 Skill 不会启动后端或创建数据库；完整 Windows 本地后端尚未实机验收。详细选项见 [部署指南](DEPLOYMENT.md)与 [WorkBuddy 指南](WORKBUDDY.md)。

## iPhone：单独添加主屏组件

这部分不要求先接入 WorkBuddy，但需要一台已有日程服务或远程摘要连接的 Mac。Mac 与 iPhone 必须使用同一 Apple 账户，并开启 iCloud Drive。只有 Windows、没有 Mac 时，先用手机浏览器访问自己的 HTTPS 日程网页。

![iPhone 主屏组件添加流程示意](https://github.com/jterroblate/dayfold-planner/releases/download/v1.0.2/dayfold-iphone-guide.png)

*图为操作流程示意，不是真实 iPhone 截图。*

1. **手机准备**：从 [App Store 安装 Scriptable](https://apps.apple.com/app/scriptable/id1405459188) 并打开，点 `+` 新建脚本，命名为“初始化”，写入下面一行并保存（实际可能显示 `Done`／完成，图中为操作示意）：

   ```javascript
   Script.complete()
   ```

2. **Mac 开同步**：使用 Mac 应用时，从菜单栏“小组件 → 设置 iPhone 小组件…”开启。源码服务用户在已有日程服务所用的同一项目、同一数据目录中，保持服务运行，再开一个终端执行：

   ```sh
   npm run widget:sync
   npm run widget:sync -- --watch
   ```

   第二条持续检查摘要，需保持运行；若使用 `PLANNER_DATA_DIR` 或自定义端口，必须与原服务一致。也可以把下面这句话交给 WorkBuddy：

   > 请按 docs/IPHONE-SCRIPTABLE.md，为我目前这份日程开启 Scriptable 同步并保持 watch 运行。沿用已有项目、端口和数据目录，不创建空数据库；先检查手机初始化产生的真实 iCloud 容器，不手工伪造文件夹。

3. **手机运行脚本**：等 Scriptable 中出现“时序日程”，点开并运行一次，按系统提示确认所需权限。如果还没出现，先等 iCloud 传输，再在 Mac 查看同步状态：`npm run widget:sync -- --status`。
4. **添加组件**：长按 iPhone 主屏空白处 → 添加小组件 → 搜索 Scriptable → 选择需要的大小 → 添加。
5. **选择内容**：长按新组件 → 编辑小组件，将 `Script` 设为“时序日程”，`Parameter` 填 `today`，然后回到主屏。

远程服务器作为主服务时，Mac 应使用它的 HTTPS 地址和组件只读令牌桥接，不要另启动空库；配置方法见 [Scriptable 完整步骤](IPHONE-SCRIPTABLE.md)。

组件显示的是摘要：Mac 检查、iCloud 传输、iPhone 读取和系统重绘各需时间。`--watch` 约每两分钟检查一次，不代表主屏每两分钟刷新。保持 Mac 在线，必要时在手机运行一次“时序日程”；不能保证秒刷新。网页保存成功也不等于主屏已经重绘。

## 添加日程与外出使用

- **文字**：在网页录入，或对 WorkBuddy 说清日期、起止时间与事项；修改时说明要改原安排。
- **截图**：使用支持图片输入的 WorkBuddy 模型，上传聊天／日程截图并说“按图添加”。助手先用 `resolve_capture` 校验原消息日与必要信息；“明天”不直接按上传日算，缺时长或尚未确定会先问清。后端不会直接识图或自动保存图片。工具成功并读回后才算存入日程。
- **外出编辑**：手机网页和远程 Agent 需要自己的安全 HTTPS 入口。`127.0.0.1` 只代表当前电脑；不提供外网访问。自己的域名与部署见 [部署指南](DEPLOYMENT.md)。如果主服务在 Mac，Mac 关机或离线时无法远程写入。

同一个人的所有入口连接同一主服务。手机网页保存后，电脑／Agent 重新读取可见同一记录；主屏组件还需等待摘要和系统刷新。测试与实机的区别见 [验证范围](VERIFICATION.md)。

Scriptable 的主屏添加与选择脚本操作可对照 [官方小组件入门](https://scriptable.app/docs/first-widget/)。
