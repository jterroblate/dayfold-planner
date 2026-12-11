#!/usr/bin/env node
import { createBackup, verifyBackup, restoreBackup } from '../server/backup.mjs'

const help = `受控离线备份（所有路径必须显式指定）：
  npm run backup -- create --source /绝对路径/数据目录 --output /绝对路径/新备份目录 --stopped
  npm run backup -- verify --bundle /绝对路径/备份目录
  npm run backup -- restore --bundle /绝对路径/备份目录 --target /绝对路径/新隔离目录
  npm run backup -- restore --bundle /绝对路径/备份目录 --target /绝对路径/新隔离目录 --confirm --preview-token <预览返回值>

先正常退出应用、通知和辅助进程，才能指定 --stopped。不会自动停进程。
restore 默认只验证并预览；确认后只创建新隔离目录，不覆盖原数据、不启动服务。
备份为含凭据、通知记录及私有配置的明文目录，请按密钥保管。`

function run(args) {
  if (!args.length || ['--help', '-h', 'help'].includes(args[0])) { console.log(help); return }
  const [command, ...rest] = args
  const allowed = {
    create: new Set(['--source', '--output', '--stopped']),
    verify: new Set(['--bundle']),
    restore: new Set(['--bundle', '--target', '--confirm', '--preview-token']),
  }[command]
  if (!allowed) throw Error('命令应为 create、verify 或 restore；使用 --help 查看用法。')
  const options = {}
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i]
    if (!allowed.has(name) || Object.hasOwn(options, name)) throw Error('存在未知或重复参数；使用 --help 查看用法。')
    if (['--stopped', '--confirm'].includes(name)) options[name] = true
    else {
      const value = rest[++i]
      if (!value || value.startsWith('--')) throw Error('路径或预览 token 参数缺少值。')
      options[name] = value
    }
  }
  let result
  if (command === 'create') result = createBackup({ sourceDir: options['--source'], outputDir: options['--output'], stopped: options['--stopped'] })
  else if (command === 'verify') result = verifyBackup({ bundleDir: options['--bundle'] }).summary
  else result = restoreBackup({ bundleDir: options['--bundle'], targetDir: options['--target'], confirm: options['--confirm'], previewToken: options['--preview-token'] })
  console.log(JSON.stringify(result, null, 2))
}

try { run(process.argv.slice(2)) } catch (error) {
  // Never print credentials, private configuration, SQL rows, command output or
  // a stack trace. File-system errors may identify a user-selected local path.
  console.error('备份操作未完成：' + error.message)
  process.exitCode = 1
}
