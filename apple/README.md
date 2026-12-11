# iPhone 与 Mac 客户端源码

本目录提供两条可选 iPhone 路径：使用 [Scriptable](../docs/IPHONE-SCRIPTABLE.md) 读取自己的 iCloud 摘要，或自行构建原生 iOS App／WidgetKit 扩展。它们使用自己的服务与数据，不包含任何现成账号或公开后端。

## 原生 iOS 工程

`Planner.xcodeproj` 包含 iOS 17+ App 与 WidgetKit 扩展，共享数据解码、日期归属、只读 HTTPS 客户端与钥匙串配置。

1. 在安装完整 Xcode 的 Mac 打开工程，选择 Planner scheme。
2. 在两个 target 选择自己的 Team，将 Bundle Identifier 改成自己能签名的一组 ID。扩展 ID 以宿主 App ID 加点开头，两个 target 保持相同 `PLANNER_KEYCHAIN_SUFFIX`。
3. 在自己的 iPhone 构建运行。可用 [同网段配对](../docs/IPHONE-LAN.md)，或填写自己可达的 HTTPS 服务与其小组件只读令牌。
4. 点击“验证并保存”，实际读取成功后保存到共享钥匙串；在系统小组件图库添加所需视图。

跨蜂窝网络需要自己的 HTTPS 服务；同网段配对不是远程编辑入口。原生组件只读，写入通过网页或 Agent 的业务服务完成。

## Mac 与验证

Mac 应用的桌面扩展源码位于 [desktop/widget](../desktop/widget/README.md)，不依赖 iPhone。可以从项目根目录运行 `node apple/lan/verify-swift.mjs`，用临时回环 HTTPS 检查共享 Swift 客户端；需要 Swift SDK 与 OpenSSL。

组件请求的刷新时间只是系统最早可刷新时间。目标 iOS SDK 构建、签名、局域网权限、安装、主屏显示与刷新必须在自己的设备验收；代码或 CSS 模拟不等于这些实机结果。[Apple WidgetKit 刷新说明](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date)
