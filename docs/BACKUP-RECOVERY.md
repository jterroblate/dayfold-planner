# 受控离线备份与隔离恢复

数据目录包含数据库、凭据、通知账本和同步配置。只复制源码或单个 SQLite 文件不能完整恢复账户。备份是含秘密的明文私有目录，不应上传 GitHub、附在公开 issue 或放进公开网盘。

当前受控工具依赖 POSIX 文件权限与 `lsof`，用于 macOS／具备相应工具的类 Unix 环境。Windows 上不能据此命令宣称已经完成受控备份验证；应先在目标平台评估支持，不能绕过失败检查。

## 先停止所有相关进程

正常退出 Mac 应用或源码服务，并停止使用同一数据目录的 MCP、通知、云盘同步、局域网和网页转发辅助进程。保持停服，直到备份结束。`--stopped` 表示使用者已完成此步骤，不会自动杀进程。

工具还会检查协作租约与打开句柄。遇到租约、未知文件、权限或打开句柄错误，应在本机人工查明，不要删除锁来强行通过。

## 创建和校验

从项目目录执行，路径替换为自己的绝对路径，输出位置必须是全新的私有目录：

```sh
npm run backup -- create --source /path/to/private-data --output /path/to/new-backup --stopped
npm run backup -- verify --bundle /path/to/new-backup
```

创建过程校验文件清单、长度和 SHA-256，并在隔离副本中执行 SQLite 版本、完整性及外键检查。验证不迁移源数据库。备份包含通知记录及已知私有配置，应与密钥同样保管。

## 预览隔离恢复

```sh
npm run backup -- restore --bundle /path/to/new-backup --target /path/to/new-rehearsal
```

默认只输出预览；核对目标是全新目录后，使用该次返回的 preview token：

```sh
npm run backup -- restore --bundle /path/to/new-backup --target /path/to/new-rehearsal --confirm --preview-token PREVIEW_TOKEN
```

恢复不会覆盖原数据，也不会自动启动服务。演练完成后应先只读核对记录和版本；需要切换正式目录时另行停服、备份并明确选择恢复点，避免用旧备份覆盖备份之后的修改。旧程序可能无法打开新 schema，不应直接降级运行真实库。

文件校验不是签名，不能证明同时改写备份与清单的人可信。本机单盘副本也不能抵御整盘损坏；加密、异机保存和保留策略由部署者另外管理。
