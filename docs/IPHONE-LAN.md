# 原生 iPhone 的同网段只读配对

原生工程是可选路径，需完整 Xcode、自行签名和 iPhone 真机。若只想快速在主屏查看，可以优先使用 [Scriptable](IPHONE-SCRIPTABLE.md)。

Mac 应用可从菜单栏开启 iPhone 局域网连接，选择自己的私网接口并复制配对码。在自己构建的 iOS App 选择局域网配对，输入该码，实际验证读取成功后再保存。首次网络访问可能需要系统局域网权限。

源码高级用法从项目目录运行：

```sh
node apple/lan/serve.mjs interfaces
node apple/lan/serve.mjs start
```

该辅助进程默认使用 Mac 应用的数据目录；源码服务使用 `.planner/` 时，必须为它显式设置与主服务相同的 `PLANNER_DATA_DIR`。有多个接口时按输出选择自己的私网 IPv4，并用 `--ip` 指定。需要 OpenSSL 生成自己的证书和密钥。

入口使用单独的 HTTPS 端口及只读身份，配对码固定证书指纹，并绑定选定私网接口。它不允许业务写入、不能作为跨蜂窝编辑入口，也不会开放本机 Agent 令牌。配对码和本机生成的密钥都是自己的私有资料，不要放进仓库。

测试可运行 `node apple/lan/verify-swift.mjs`，需要 Mac Swift SDK 与 OpenSSL；该测试使用临时回环服务，不能代替目标手机的网络权限和实际配对。
