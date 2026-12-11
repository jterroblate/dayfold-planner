# 参与贡献

欢迎修复问题、改进文档和补充可复现的测试。先阅读 [产品范围](PRD.md)、[架构](ARCHITECTURE.md)和[开发约定](AGENTS.md)，让网页与 Agent 继续使用同一业务规则。

## 本地开发

```sh
npm ci
npm run build
npm test
npm run test:scriptable
npm run test:browser
```

浏览器测试需要 Chrome。开发网页可运行 `npm run dev`，同时保持自己的本机后端运行。只使用合成记录和测试目录，不连接维护者或其他用户的真实数据、MCP 配置或服务器。

提交变更时说明具体问题、修改后的行为、如何验证及平台边界。改期应更新同一 ID，写入必须鉴权并校验；排程与批量高影响操作保留预览确认。新增业务规则放在共享服务层，不仅在某个前端隐藏问题。

## 发布前检查

公开内容包括 Git 索引和提交元数据。提交前先人工检查文件清单与差异，确保没有数据库、凭据、私钥、个人截图、日志、部署地址或真实机器路径，再运行：

```sh
npm run audit:public -- --git-index
```

该命令扫描已暂存文件的实际 blob 和已有提交元数据，不证明所有类型的个人内容都已自动识别；人工审阅仍然必要。不要使用真实个人资料作为测试 fixture。

需要制作源码／WorkBuddy 分发包时，安装 Python 3 与 Git，并在审阅的 Git 索引基础上运行：

```sh
npm run package:source
```

输出位于 `release/public-source/`，包含源码 ZIP、WorkBuddy 连接器 ZIP、独立技能 ZIP 和校验和。打包器只读取已审计的索引内容，排除 Git 元数据、运行数据和生成的 Mac 二进制；不要另用整个工作目录压缩来替代它。发行 Mac 应用需自行处理架构、签名、公证和隐私检查。

公开 issue 使用版本、平台、合成复现步骤和脱敏错误；不要附完整数据库或令牌。安全问题按[安全说明](docs/SECURITY.md)处理。

贡献的代码和文档以项目的 [MIT License](LICENSE) 分发。
